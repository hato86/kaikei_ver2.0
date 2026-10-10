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
  if (Number.isFinite(paid) && !Number.isInteger(paid)) return { ok: false, error: 'お預かりは1円単位の整数で入力してください' };
  if (!Number.isInteger(paid) || paid < total) {
    return { ok: false, error: `お預かりが ${total - (Number.isInteger(paid) ? paid : 0)} 円足りません` };
  }
  return { ok: true, change: paid - total };
}

// 札番号を探す順番。last の次から 1..count を1周する（N の次は 1）。
// last が範囲外（初回の 0 や、札の枚数を減らした後）なら 1 番から。
// 会計の割り当て（allocateTicket）と、会計画面の「次に渡す番号札」の表示（predictNextTicket）で同じ順番を使う。
export function ticketSearchOrder(last, count) {
  const start = Number.isInteger(last) && last >= 1 && last <= count ? last : 0;
  return Array.from({ length: count }, (_, i) => ((start + i) % count) + 1);
}

// 札番号の循環割り当て。探す順番で最初に isFree(n) が真の番号を返す。空きがなければ null。
// isFree は Promise を返してよい（トランザクション内の読み取りを想定）。
export async function allocateTicket(last, count, isFree) {
  for (const n of ticketSearchOrder(last, count)) {
    if (await isFree(n)) return n;
  }
  return null;
}

// 会計画面の「次に渡す番号札」。statusOf(n) は札の状態（札のデータが無ければ undefined）。
// 会計の割り当てと同じく、札が無いか 'free' なら空きとみなす（使用中・停止中は飛ばす）。空きがなければ null。
export function predictNextTicket(last, count, statusOf) {
  return ticketSearchOrder(last, count).find((n) => {
    const s = statusOf(n);
    return s == null || s === 'free';
  }) ?? null;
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
  // 並びは STOCK_ITEMS の順にそろえる（Firestore から届いた map はキーの順番が保たれないため）
  const parts = Object.keys(STOCK_ITEMS).filter((k) => item.usage?.[k] != null).map((k) => [k, item.usage[k]]);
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

// 管理画面の数値入力。0〜9 の数字だけで、min〜max に収まれば数値、そうでなければ null。
// 全角の数字・空白（日本語入力のまま打った）も半角にそろえてから読む。
export function parseAmount(text, { min = 0, max = 1000000 } = {}) {
  if (typeof text !== 'string') return null;
  const s = text.normalize('NFKC').trim();
  if (!/^\d{1,7}$/.test(s)) return null;
  const v = Number(s);
  return v >= min && v <= max ? v : null;
}

// 注文の一覧から営業日の集計を数え直す（daily/{日付} の検算用）。
// orders は会計した件数（取消を含む）、revenue と byProduct は取消を除いた分。
export function recomputeDaily(orders) {
  const r = { revenue: 0, orders: 0, cancelled: 0, byProduct: {} };
  for (const o of orders) {
    r.orders++;
    if (o.status === 'cancelled') {
      r.cancelled++;
      continue;
    }
    r.revenue += o.total;
    for (const it of o.items ?? []) r.byProduct[it.productId] = (r.byProduct[it.productId] ?? 0) + it.qty;
  }
  return r;
}

// 記録されている集計と数え直した集計の食い違いを返す（無い項目は 0 とみなす）。一致すれば空配列。
export function compareDaily(stored, recomputed) {
  const diffs = [];
  for (const k of ['revenue', 'orders', 'cancelled']) {
    if ((stored?.[k] ?? 0) !== recomputed[k]) diffs.push({ field: k, stored: stored?.[k] ?? 0, recomputed: recomputed[k] });
  }
  const ids = new Set([...Object.keys(stored?.byProduct ?? {}), ...Object.keys(recomputed.byProduct)]);
  for (const id of ids) {
    const a = stored?.byProduct?.[id] ?? 0;
    const b = recomputed.byProduct[id] ?? 0;
    if (a !== b) diffs.push({ field: `byProduct.${id}`, stored: a, recomputed: b });
  }
  return diffs;
}

// 管理画面の札の一覧。1〜count に、範囲外でも使用中の札を加えて番号順に返す。
// state: free / disabled / cooking / ready / orphan（使用中なのに持ち主の注文が見当たらない＝解放してよい札）
// tickets: [{ n, status, issuedAt(ミリ秒) }]、activeOrders: [{ id, ticket, createdAt(ミリ秒) }]
// activeOrders が null（注文をまだ読み込んでいない）なら、使用中の札を「持ち主なし」と決めつけない
export function ticketBoard(tickets, activeOrders, count) {
  const byN = new Map(tickets.map((t) => [t.n, t]));
  const inUse = (t) => t.status === 'cooking' || t.status === 'ready';
  const nums = new Set([...Array.from({ length: count }, (_, i) => i + 1), ...tickets.filter(inUse).map((t) => t.n)]);
  return [...nums].sort((a, b) => a - b).map((n) => {
    const t = byN.get(n);
    if (!t || !inUse(t)) return { n, state: t?.status ?? 'free' };
    if (activeOrders === null) return { n, state: t.status };
    const owner = activeOrders.find((o) => o.ticket === n && o.createdAt === t.issuedAt);
    return owner ? { n, state: t.status, orderId: owner.id } : { n, state: 'orphan', issuedAt: t.issuedAt };
  });
}

// 在庫の操作を確定する前に結果を見せるための計算。
// mode: 'refill'（補充＝今の在庫に足す）/ 'count'（数え直し＝数えた値に合わせる）
export function stockChange(current, mode, amount) {
  const after = mode === 'refill' ? current + amount : amount;
  return { before: current, after, delta: after - current };
}

// 番号札の一覧（ticketBoard の結果）を状態ごとに数える。使用中 = 調理中 + お渡し待ち
export function ticketCounts(board) {
  const c = { free: 0, inUse: 0, disabled: 0, orphan: 0 };
  for (const t of board) {
    if (t.state === 'cooking' || t.state === 'ready') c.inUse++;
    else c[t.state] = (c[t.state] ?? 0) + 1;
  }
  return c;
}

// 売上の日付の選択肢。記録のある日に今日を加え、新しい順に並べる（今日はまだ記録が無くても選べる）
export function salesDayOptions(recordedDays, today) {
  return [...new Set([today, ...recordedDays])].sort((a, b) => b.localeCompare(a));
}

// 管理画面の設定。文字列の入力を受け取り、{ ok, value } か { ok: false, error } を返す。
export function validateSettings({ ticketCount, potato_g, nugget_pcs }) {
  const count = parseAmount(ticketCount, { min: 1, max: 999 });
  if (count == null) return { ok: false, error: '札の枚数は 1〜999 で入力してください' };
  const lowStock = { potato_g: parseAmount(potato_g), nugget_pcs: parseAmount(nugget_pcs) };
  if (lowStock.potato_g == null || lowStock.nugget_pcs == null) {
    return { ok: false, error: '在庫の警告ラインは 0 以上の整数で入力してください' };
  }
  return { ok: true, value: { ticketCount: count, lowStock } };
}

// ---- お客さん用の呼出の一覧（まとめ表 board/current）----
// まとめ表の中身: { "12": { s: 'cooking' | 'ready', at: 発行時刻(ミリ秒) }, ... }（使用中の札だけ）

// まとめ表を、発行の古い順の2列にする
export function boardLists(entries) {
  const list = Object.entries(entries ?? {})
    .map(([n, v]) => ({ n: Number(n), s: v.s, at: v.at ?? Infinity }))
    .sort((a, b) => a.at - b.at || a.n - b.n);
  return {
    cooking: list.filter((e) => e.s === 'cooking').map((e) => e.n),
    ready: list.filter((e) => e.s === 'ready').map((e) => e.n),
  };
}

// 札（tickets コレクション）からまとめ表を作る。[{ n, status, issuedAt(ミリ秒) }] → まとめ表
// 管理画面の食い違いチェック・作り直しと、テストの検算に使う。
export function boardFromTickets(tickets) {
  return Object.fromEntries(tickets
    .filter((t) => t.status === 'cooking' || t.status === 'ready')
    .map((t) => [String(t.n), { s: t.status, at: t.issuedAt }]));
}

// 呼出モニターの自動スクロールを1コマ進める。上で止まる → 下へ進む → 下で止まる → 上へ戻る、をくり返す。
// st: 前のコマの状態 { phase: 'top' | 'down' | 'bottom' | 'up', pos(px), since(止まり始めた時刻) }（最初は undefined）
// max: スクロールできる量(px)。1 以下なら入りきっているので一番上のまま。
// speed: 下へ進む速さ(px/秒)。上へ戻るときは upFactor 倍で戻る。
export function scrollStep(st, { max, now, dt, speed, pauseMs, upFactor = 4 }) {
  if (!st || max <= 1) return { phase: 'top', pos: 0, since: now };
  const pos = Math.min(st.pos, max); // 番号が減って下が縮んだとき
  if (st.phase === 'top' || st.phase === 'bottom') {
    if (now - st.since < pauseMs) return { ...st, pos };
    return { phase: st.phase === 'top' ? 'down' : 'up', pos, since: now };
  }
  const next = pos + ((st.phase === 'down' ? speed : -speed * upFactor) * dt) / 1000;
  if (next >= max) return { phase: 'bottom', pos: max, since: now };
  if (next <= 0) return { phase: 'top', pos: 0, since: now };
  return { ...st, pos: next };
}

// 2つのまとめ表が同じか（番号・状態・発行時刻がすべて一致するか）
export function sameBoard(a, b) {
  const ka = Object.keys(a ?? {});
  const kb = Object.keys(b ?? {});
  if (ka.length !== kb.length) return false;
  return ka.every((n) => b[n] && a[n].s === b[n].s && a[n].at === b[n].at);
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
