// Firebase に依存しない計算ロジック。ブラウザと node のテストの両方から import する。

import { PRODUCTS, STOCK_ITEMS, PORTION } from './menu.js';

const productById = new Map(PRODUCTS.map((p) => [p.id, p]));

// cart: { productId: 数量 } → 注文に保存する明細の配列。
// 販売時点の名前・単価・消費量を複製して持たせる（後でメニューを変えても過去の注文が変わらないように）。
export function buildOrderItems(cart) {
  const items = [];
  for (const [id, qty] of Object.entries(cart)) {
    if (qty === 0) continue;
    if (!Number.isInteger(qty) || qty < 0) throw new Error(`数量が不正です: ${id}=${qty}`);
    const p = productById.get(id);
    if (!p) throw new Error(`存在しない商品です: ${id}`);
    items.push({ productId: p.id, name: p.name, qty, unitPrice: p.price, usage: { ...p.usage } });
  }
  return items;
}

export function orderTotal(items) {
  return items.reduce((sum, it) => sum + it.unitPrice * it.qty, 0);
}

// 注文全体で消費する在庫量。STOCK_ITEMS の全キーを 0 で埋めて返す。
export function orderUsage(items) {
  const usage = Object.fromEntries(Object.keys(STOCK_ITEMS).map((k) => [k, 0]));
  for (const it of items) {
    for (const [k, amount] of Object.entries(it.usage)) usage[k] += amount * it.qty;
  }
  return usage;
}

// 会計確定前のチェック。問題なければ { ok: true, change }、ダメなら { ok: false, error }。
export function checkPayment(items, paid) {
  if (items.length === 0) return { ok: false, error: '商品が選択されていません' };
  const total = orderTotal(items);
  if (!Number.isInteger(paid) || paid < total) {
    return { ok: false, error: `お預かりが ${total - (Number.isInteger(paid) ? paid : 0)} 円足りません` };
  }
  return { ok: true, change: paid - total };
}

// 札番号の循環割り当て。last の次から 1..count を1周探し、最初に isFree(n) が真の番号を返す。
// 空きがなければ null。isFree は Promise を返してよい（トランザクション内の読み取りを想定）。
// last が範囲外（初回の 0 や、札の枚数を減らした後）なら 1 番から探す。
export async function allocateTicket(last, count, isFree) {
  const start = Number.isInteger(last) && last >= 1 && last <= count ? last : 0;
  for (let i = 1; i <= count; i++) {
    const n = ((start + i - 1) % count) + 1;
    if (await isFree(n)) return n;
  }
  return null;
}

// 営業日キー（日本時間の YYYY-MM-DD）。日本は夏時間がないので +9 時間で固定。
export function businessDay(date) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// 厨房の集計。STOCK_ITEMS.kitchen に従い、total は合計量、portions は { 盛りの量: 皿数 } を返す。
// 例: { nugget_pcs: 24, potato_g: { 130: 2, 90: 3 } }。items の無い注文は無視する。
export function cookingSummary(orders) {
  const sum = Object.fromEntries(Object.entries(STOCK_ITEMS).map(([k, s]) => [k, s.kitchen === 'total' ? 0 : {}]));
  for (const o of orders) {
    for (const it of o.items ?? []) {
      for (const [k, amount] of Object.entries(it.usage ?? {})) {
        if (STOCK_ITEMS[k]?.kitchen === 'total') sum[k] += amount * it.qty;
        else if (STOCK_ITEMS[k]) sum[k][amount] = (sum[k][amount] ?? 0) + it.qty;
      }
    }
  }
  return sum;
}

// 厨房に出す1行。単品は量だけ、セットは中身を書く。
// 例: 「ポテト × 2（130g）」「セット × 2（ポテト90g＋ナゲット3個）」
export function kitchenLine(item) {
  const parts = Object.entries(item.usage ?? {}).filter(([k]) => STOCK_ITEMS[k]);
  const detail = parts.length === 1
    ? `${parts[0][1]}${STOCK_ITEMS[parts[0][0]].unit}`
    : parts.map(([k, a]) => `${STOCK_ITEMS[k].label}${a}${STOCK_ITEMS[k].unit}`).join('＋');
  return `${item.name} × ${item.qty}（${detail}）`;
}

// URL の ?n= を札番号に変換する。1〜999 の整数でなければ null。
export function parseTicketParam(value) {
  if (typeof value !== 'string' || !/^\d{1,3}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 ? n : null;
}

// お客さんページの表示を決める。
// ticket: tickets/{n} の中身 { status, issuedAt(ミリ秒) }。ドキュメントが無ければ null。
// seen: このページで最初に見た札の発行時刻（ミリ秒）。まだ見ていなければ null。
// view: idle（使われていない）/ cooking / ready / done（受け取り済み、または札が次の人に渡った）
export function callView(ticket, seen) {
  const active = ticket != null && (ticket.status === 'cooking' || ticket.status === 'ready');
  if (seen == null) {
    return active ? { view: ticket.status, seen: ticket.issuedAt } : { view: 'idle', seen: null };
  }
  if (active && ticket.issuedAt === seen) return { view: ticket.status, seen };
  return { view: 'done', seen };
}

// 呼出モニター用。[{ n, status, issuedAt(ミリ秒) }] を発行の古い順に2列へ分ける。
export function boardColumns(tickets) {
  const sorted = [...tickets].sort((a, b) => a.issuedAt - b.issuedAt);
  return {
    cooking: sorted.filter((t) => t.status === 'cooking').map((t) => t.n),
    ready: sorted.filter((t) => t.status === 'ready').map((t) => t.n),
  };
}

// 在庫表示用。会計は止めないので、少ないかどうかの判定だけを返す。
export function stockStatus(stock, thresholds) {
  const result = {};
  for (const k of Object.keys(STOCK_ITEMS)) {
    const value = stock[k] ?? 0;
    // 会計を止めないので value は負になりうる。食数は 0 で下止めする。
    result[k] = { value, portions: Math.max(0, Math.floor(value / PORTION[k])), low: value < thresholds[k] };
  }
  return result;
}
