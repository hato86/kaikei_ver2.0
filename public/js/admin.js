// 管理画面。売上（今日がいちばん上）、在庫の補充・数え直し、番号札の使用停止・解放、設定。

import { doc, collection, query, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { db } from './firebase.js';
import { STOCK_ITEMS, PRODUCTS, DEFAULTS } from './menu.js';
import {
  parseAmount, compareDaily, ticketBoard, ticketCounts, validateSettings, stockStatus, stockChange,
  salesDayOptions, businessDay, boardFromTickets, sameBoard,
} from './logic.js';
import {
  refillStock, countStock, setTicketDisabled, releaseTicket, saveSettings, recomputeFromOrders, rebuildBoard,
  resetTicketCounter,
} from './admin-ops.js';
import { h, yen, clockOf, act, messageFor } from './dom.js';
import { setupStaffLogin, connectionPill } from './staff-login.js';
import { watchActiveOrders, millisOf } from './active-orders.js';

const $ = (id) => document.getElementById(id);
const errorEl = $('action-error');
const TICKET_STATE = { free: '空き', cooking: '使用中（調理中）', ready: '使用中（お渡し待ち）', disabled: '停止中', orphan: '持ち主なし' };

let settings = DEFAULTS;
let stock = {};
let tickets = [];
let activeOrders = null; // 注文を読み込むまでは null（札を「持ち主なし」と決めつけないため）
let days = []; // daily/{日付} の記録
let selectedDay = businessDay(new Date());
let settingsDirty = false; // 設定を編集中なら、Firestore の更新で入力欄を上書きしない
let unsubscribers = [];
const net = connectionPill($('net'), 'オフライン：操作できません');

setupStaffLogin((user) => {
  unsubscribers.forEach((off) => off());
  unsubscribers = [];
  if (user) start();
}, {
  leaveGuard: () => (settingsDirty ? '設定がまだ保存されていません。移動しますか？' : null),
});

function start() {
  activeOrders = null;
  const onError = (err) => { errorEl.textContent = messageFor(err); };
  unsubscribers.push(onSnapshot(doc(db, 'config', 'app'), (s) => {
    const data = s.data() ?? {};
    settings = { ...DEFAULTS, ...data, lowStock: { ...DEFAULTS.lowStock, ...(data.lowStock ?? {}) } };
    if (!settingsDirty) fillSettings();
    renderStock();
    renderTickets();
  }, onError));
  unsubscribers.push(onSnapshot(doc(db, 'stock', 'current'), { includeMetadataChanges: true }, (s) => {
    stock = s.data() ?? {};
    net.setServer(!s.metadata.fromCache);
    renderStock();
  }, onError));
  unsubscribers.push(onSnapshot(query(collection(db, 'stock_logs'), orderBy('at', 'desc'), limit(10)),
    (qs) => renderLogs(qs.docs.map((d) => d.data())), onError));
  unsubscribers.push(onSnapshot(collection(db, 'tickets'), (qs) => {
    tickets = qs.docs.map((d) => ({ n: Number(d.id), status: d.data().status, issuedAt: d.data().issuedAt?.toMillis() ?? null }));
    renderTickets();
    checkBoard();
  }, onError));
  unsubscribers.push(onSnapshot(doc(db, 'board', 'current'), (s) => {
    const raw = s.exists() ? (s.data().tickets ?? {}) : {};
    boardEntries = Object.fromEntries(Object.entries(raw).map(([n, v]) => [n, { s: v.s, at: v.at?.toMillis() ?? null }]));
    checkBoard();
  }, onError));
  unsubscribers.push(watchActiveOrders(db, (orders) => { activeOrders = orders; renderTickets(); }, onError));
  unsubscribers.push(onSnapshot(collection(db, 'daily'), (qs) => {
    days = qs.docs.map((d) => ({ day: d.id, ...d.data() }));
    renderSales();
  }, onError));
}

// ---------- 売上 ----------

function renderSales() {
  const today = businessDay(new Date());
  const options = salesDayOptions(days.map((d) => d.day), today);
  $('day-select').replaceChildren(...options.map((d) => h('option', { value: d, selected: d === selectedDay },
    d === today ? `${d}（今日）` : d)));
  const d = days.find((x) => x.day === selectedDay) ?? {};
  const orders = d.orders ?? 0;
  const cancelled = d.cancelled ?? 0;
  $('sales-revenue').textContent = yen(d.revenue ?? 0);
  $('sales-stats').replaceChildren(
    h('li', {}, h('span', {}, '会計'), h('strong', {}, `${orders}件`)),
    h('li', {}, h('span', {}, '取消'), h('strong', {}, `${cancelled}件`)),
    h('li', {}, h('span', {}, '有効'), h('strong', {}, `${orders - cancelled}件`)));
  // 商品ごとの販売数。横棒は一番売れた商品を 100% として比べるためのもの。メニューに無い商品も出す
  const ids = [...new Set([...PRODUCTS.map((p) => p.id), ...Object.keys(d.byProduct ?? {})])];
  const counts = ids.map((id) => ({ id, name: PRODUCTS.find((p) => p.id === id)?.name ?? id, n: d.byProduct?.[id] ?? 0 }));
  const max = Math.max(1, ...counts.map((c) => c.n));
  $('sales-products').replaceChildren(...counts.map((c) => h('li', {},
    h('span', { class: 'sp-name' }, c.name),
    h('span', { class: 'sp-bar' }, h('span', { style: `width:${(c.n / max) * 100}%` })),
    h('strong', { class: 'sp-count' }, `${c.n}`))));
}

$('day-select').addEventListener('change', (e) => {
  selectedDay = e.target.value;
  $('verify-result').textContent = '';
  renderSales();
});

$('verify-sales').addEventListener('click', (e) => {
  const button = e.currentTarget;
  act(button, async () => {
    const day = selectedDay;
    const recomputed = await recomputeFromOrders(db, day);
    const diffs = compareDaily(days.find((x) => x.day === day), recomputed);
    $('verify-result').textContent = diffs.length === 0
      ? `合っています（${day}・注文 ${recomputed.orders}件を${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}に数え直しました）`
      : `食い違いがあります：${diffs.map((x) => `${x.field} 記録 ${x.stored} / 数え直し ${x.recomputed}`).join('、')}`;
    $('verify-result').className = diffs.length === 0 ? 'verify-result ok' : 'verify-result ng';
  }, errorEl, { reenable: true });
});

// ---------- 在庫 ----------

const fmt = (v, unit) => `${v.toLocaleString('ja-JP')}${unit}`;
const signed = (v, unit) => `${v >= 0 ? '＋' : '−'}${fmt(Math.abs(v), unit)}`;

// 補充と数え直しは、質問の文・結果の見せ方・確定ボタンの文をすべて変えて、取り違えを防ぐ
const STOCK_MODE = {
  refill: {
    title: (info) => `${info.label}を補充する`,
    question: (info) => `届いた・開けた分は何${info.unit}ですか？　今の在庫に足します。`,
    preview: (c, info) => `今 ${fmt(c.before, info.unit)} → 補充後 ${fmt(c.after, info.unit)}`,
    ok: (c, info) => `${fmt(c.delta, info.unit)} 足す`,
    run: refillStock,
    valid: (v) => v > 0,
  },
  count: {
    title: (info) => `${info.label}を数え直す`,
    question: (info) => `実物を量った（数えた）結果は何${info.unit}ですか？　在庫をこの数に合わせます。売れた分の計算とずれたときに使います。`,
    preview: (c, info) => `今 ${fmt(c.before, info.unit)} → ${fmt(c.after, info.unit)} に直す（${signed(c.delta, info.unit)}）`,
    ok: (c, info) => `${fmt(c.after, info.unit)} に合わせる`,
    run: countStock,
    valid: (v) => v >= 0,
  },
};

let stockTarget = null; // { item, mode }
let stockSaving = false; // 確定を送っている間

const stockCards = Object.entries(STOCK_ITEMS).map(([item, info]) => {
  const amount = h('p', { class: 'stock-amount' });
  const sub = h('p', { class: 'stock-sub' });
  const card = h('div', { class: `stock-item stock-${item}`, 'data-item': item },
    h('p', { class: 'stock-name' }, info.label), amount, sub,
    h('div', { class: 'stock-actions' },
      h('button', { type: 'button', class: 'btn-primary', 'data-mode': 'refill', onclick: () => openStock(item, 'refill') }, '＋ 補充する'),
      h('button', { type: 'button', class: 'btn-plain', 'data-mode': 'count', onclick: () => openStock(item, 'count') }, '数え直す')));
  return { item, info, card, amount, sub };
});
$('stock-items').replaceChildren(...stockCards.map((c) => c.card));

function renderStock() {
  const st = stockStatus(stock, settings.lowStock);
  for (const { item, info, card, amount, sub } of stockCards) {
    card.classList.toggle('low', st[item].low);
    amount.textContent = fmt(st[item].value, info.unit);
    sub.textContent = `約${st[item].portions}食分${st[item].low ? '・残りわずか' : ''}`;
  }
  // 確定を送っている間は描き直さない（手元に先に反映された在庫で、確定ボタンが押せる状態に戻ってしまうため）
  if (stockTarget && !stockSaving) updateStockPreview();
}

function openStock(item, mode) {
  stockTarget = { item, mode };
  const info = STOCK_ITEMS[item];
  const m = STOCK_MODE[mode];
  const dialog = $('stock-dialog');
  dialog.dataset.mode = mode;
  $('stock-title').textContent = m.title(info);
  $('stock-question').textContent = m.question(info);
  $('stock-unit').textContent = info.unit;
  $('stock-amount').value = '';
  $('stock-error').textContent = '';
  updateStockPreview();
  dialog.showModal();
  $('stock-amount').focus();
}

function updateStockPreview() {
  const { item, mode } = stockTarget;
  const info = STOCK_ITEMS[item];
  const m = STOCK_MODE[mode];
  const v = parseAmount($('stock-amount').value);
  const ok = v != null && m.valid(v);
  const change = ok ? stockChange(stock[item] ?? 0, mode, v) : null;
  $('stock-preview').textContent = ok ? m.preview(change, info) : `今 ${fmt(stock[item] ?? 0, info.unit)}`;
  $('stock-ok').textContent = ok ? m.ok(change, info) : '量を入れてください';
  $('stock-ok').disabled = !ok;
}

$('stock-amount').addEventListener('input', updateStockPreview);
$('stock-cancel').addEventListener('click', () => $('stock-dialog').close());
$('stock-dialog').addEventListener('close', () => { stockTarget = null; });

$('stock-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const { item, mode } = stockTarget;
  const v = parseAmount($('stock-amount').value);
  stockSaving = true;
  act($('stock-ok'), async () => {
    await STOCK_MODE[mode].run(db, item, v);
    $('stock-dialog').close();
  }, $('stock-error'), { reenable: true }).finally(() => { stockSaving = false; });
});

function renderLogs(logs) {
  $('stock-logs').replaceChildren(...(logs.length === 0
    ? [h('li', { class: 'empty' }, 'まだありません')]
    : logs.map((l) => {
      const info = STOCK_ITEMS[l.item] ?? { label: l.item, unit: '' };
      const text = l.type === 'refill'
        ? `補充 ${info.label} ${signed(l.value, info.unit)}`
        : `数え直し ${info.label} ${fmt(l.before, info.unit)} → ${fmt(l.value, info.unit)}`;
      return h('li', {}, h('span', { class: 'log-time' }, clockOf(l.at)), text);
    })));
}

// ---------- 番号札 ----------

let board = [];

function renderTickets() {
  const owners = activeOrders && activeOrders.map((o) => ({ id: o.id, ticket: o.ticket, createdAt: millisOf(o.createdAt) }));
  board = ticketBoard(tickets, owners, settings.ticketCount);
  const c = ticketCounts(board);
  $('ticket-summary').replaceChildren(
    h('span', {}, `空き ${c.free}`), h('span', {}, `使用中 ${c.inUse}`), h('span', {}, `停止中 ${c.disabled}`),
    h('span', { class: c.orphan > 0 ? 'warn' : null }, `持ち主なし ${c.orphan}`));
  $('ticket-grid').replaceChildren(...board.map((t) => h('li', {},
    h('button', {
      type: 'button',
      class: `tk tk-${t.state === 'ready' ? 'cooking' : t.state}`,
      'data-ticket': t.n,
      'aria-label': `札 ${t.n} 番 ${TICKET_STATE[t.state] ?? t.state}`,
      onclick: () => openTicket(t.n),
    }, t.n))));
}

// お客さん用の一覧（まとめ表）が札と食い違っていないか見張る。札とまとめ表は同じトランザクションで
// 書くが、この画面に届くタイミングは一瞬ずれることがあるので、5秒続いたときだけ知らせる。
const MISMATCH_MS = 5000;
let boardEntries = null; // null = まだ読んでいない
let mismatchTimer = null;

function checkBoard() {
  if (boardEntries == null) return;
  if (sameBoard(boardEntries, boardFromTickets(tickets))) {
    clearTimeout(mismatchTimer);
    mismatchTimer = null;
    $('board-check').hidden = true;
  } else if (!mismatchTimer && $('board-check').hidden) {
    mismatchTimer = setTimeout(() => {
      mismatchTimer = null;
      $('board-check').hidden = sameBoard(boardEntries, boardFromTickets(tickets));
    }, MISMATCH_MS);
  }
}

$('board-rebuild').addEventListener('click', (e) => {
  act(e.currentTarget, () => rebuildBoard(db), errorEl, { reenable: true });
});

const TICKET_ACTION = {
  free: {
    explain: '空いている札です。札を紛失したときは使用停止にすると、会計でこの番号が使われなくなります。',
    label: '使用停止にする（紛失したとき）',
    run: (t) => setTicketDisabled(db, t.n, true),
  },
  disabled: {
    explain: '使用停止中です。会計ではこの番号を使いません。札が見つかったら再開してください。',
    label: '使用を再開する（札が見つかった）',
    run: (t) => setTicketDisabled(db, t.n, false),
  },
  orphan: {
    explain: '使用中になっていますが、対応する注文がありません。空きに戻すと、会計でまた使えるようになります。',
    label: '空きに戻す（解放）',
    run: (t) => releaseTicket(db, t.n, t.issuedAt),
  },
  cooking: { explain: 'お客さんが使っている札です。受け渡しが済むと自動で空きに戻ります。' },
  ready: { explain: 'お客さんが使っている札です。受け渡しが済むと自動で空きに戻ります。' },
};

// 番号を1番に戻す。暗証番号は「うっかり押した」を防ぐためのもの。ページのコードは誰でも見られるので
// 秘密の守りにはならない（外の人がそもそも書き込めないのは、ログインとセキュリティルールのおかげ）。
const RESET_PIN = '0806';

$('reset-counter').addEventListener('click', () => {
  $('reset-pin').value = '';
  $('reset-error').textContent = '';
  $('reset-ok').disabled = true;
  $('reset-dialog').showModal();
  $('reset-pin').focus();
});
$('reset-pin').addEventListener('input', () => {
  $('reset-error').textContent = '';
  $('reset-ok').disabled = $('reset-pin').value.trim().length !== RESET_PIN.length;
});
$('reset-cancel').addEventListener('click', () => $('reset-dialog').close());
$('reset-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if ($('reset-pin').value.trim() !== RESET_PIN) {
    $('reset-error').textContent = '暗証番号が違います';
    $('reset-pin').value = '';
    $('reset-ok').disabled = true;
    $('reset-pin').focus();
    return;
  }
  act($('reset-ok'), async () => {
    await resetTicketCounter(db);
    $('reset-dialog').close();
    $('reset-msg').textContent = `番号を1番に戻しました（${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}）`;
  }, $('reset-error'), { reenable: true });
});

function openTicket(n) {
  const t = board.find((x) => x.n === n);
  const a = TICKET_ACTION[t.state];
  $('ticket-title').textContent = `札 ${t.n} 番：${TICKET_STATE[t.state] ?? t.state}`;
  $('ticket-explain').textContent = a?.explain ?? '';
  $('ticket-error').textContent = '';
  const close = h('button', { type: 'button', class: 'btn-plain', onclick: () => $('ticket-dialog').close() }, 'とじる');
  const run = a?.run && h('button', {
    type: 'button',
    class: 'btn-primary',
    onclick: (e) => act(e.currentTarget, async () => {
      await a.run(t);
      $('ticket-dialog').close();
    }, $('ticket-error'), { reenable: true }),
  }, a.label);
  $('ticket-actions').replaceChildren(close, ...(run ? [run] : []));
  $('ticket-dialog').showModal();
}

// ---------- 設定 ----------

function fillSettings() {
  $('set-count').value = settings.ticketCount;
  $('set-potato').value = settings.lowStock.potato_g;
  $('set-nugget').value = settings.lowStock.nugget_pcs;
}

$('settings-form').addEventListener('input', () => { settingsDirty = true; });

$('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const result = validateSettings({
    ticketCount: $('set-count').value, potato_g: $('set-potato').value, nugget_pcs: $('set-nugget').value,
  });
  if (!result.ok) {
    $('settings-msg').textContent = result.error;
    return;
  }
  act(e.submitter, async () => {
    await saveSettings(db, result.value);
    settingsDirty = false;
    $('settings-msg').textContent = '保存しました';
  }, errorEl, { reenable: true });
});
