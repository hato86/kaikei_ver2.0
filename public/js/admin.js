// 管理画面。在庫の補充・棚卸し、営業日の売上と検算、番号札の使用停止・解放、設定。

import { doc, collection, query, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { db } from './firebase.js';
import { STOCK_ITEMS, PRODUCTS, DEFAULTS } from './menu.js';
import { parseAmount, compareDaily, ticketBoard, validateSettings, stockStatus } from './logic.js';
import {
  refillStock, countStock, setTicketDisabled, releaseTicket, saveSettings, recomputeFromOrders,
} from './admin-ops.js';
import { h, yen, clockOf, act, messageFor } from './dom.js';
import { setupStaffLogin, connectionPill } from './staff-login.js';
import { watchActiveOrders, millisOf } from './active-orders.js';

const $ = (id) => document.getElementById(id);
const errorEl = $('action-error');
const TICKET_STATE = { free: '空き', cooking: '調理中', ready: 'お渡し待ち', disabled: '停止中', orphan: '持ち主なし' };

let settings = DEFAULTS;
let stock = {};
let tickets = [];
let activeOrders = [];
let days = [];
let selectedDay = null;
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
  }, onError));
  unsubscribers.push(watchActiveOrders(db, (orders) => { activeOrders = orders; renderTickets(); }, onError));
  unsubscribers.push(onSnapshot(collection(db, 'daily'), (qs) => {
    days = qs.docs.map((d) => ({ day: d.id, ...d.data() })).sort((a, b) => b.day.localeCompare(a.day));
    if (!days.some((d) => d.day === selectedDay)) selectedDay = days[0]?.day ?? null;
    renderSales();
  }, onError));
}

// ---------- 在庫 ----------

// 入力欄は最初に1回だけ作る（在庫が変わるたびに作り直すと、入力中の数字が消えるため）
const stockRows = Object.entries(STOCK_ITEMS).map(([item, info]) => {
  const input = h('input', { type: 'text', inputmode: 'numeric', class: 'amount-input', placeholder: info.unit, 'aria-label': `${info.label}の量（${info.unit}）` });
  const value = h('span', { class: 'stock-value' });
  const run = (fn, confirmText) => (e) => {
    const button = e.currentTarget;
    const v = parseAmount(input.value);
    if (v == null) {
      errorEl.textContent = `${info.label}の量は 0 以上の整数で入力してください`;
      return;
    }
    if (confirmText && !confirm(confirmText(v))) return;
    act(button, async () => { await fn(db, item, v); input.value = ''; }, errorEl, { reenable: true });
  };
  const row = h('div', { class: 'stock-row', 'data-item': item },
    h('span', { class: 'stock-label' }, info.label), value, input,
    h('button', { type: 'button', class: 'btn-plain', onclick: run(refillStock) }, '補充 ＋'),
    h('button', {
      type: 'button',
      class: 'btn-plain',
      onclick: run(countStock, (v) => `${info.label}の在庫を ${v.toLocaleString('ja-JP')}${info.unit} に上書きします（棚卸し）。よろしいですか？`),
    }, '棚卸し ＝'));
  return { item, info, row, value };
});
$('stock-rows').replaceChildren(...stockRows.map((r) => r.row));

function renderStock() {
  const st = stockStatus(stock, settings.lowStock);
  for (const { item, info, row, value } of stockRows) {
    row.classList.toggle('low', st[item].low);
    value.textContent = `${st[item].value.toLocaleString('ja-JP')}${info.unit}（約${st[item].portions}食）`;
  }
}

function renderLogs(logs) {
  $('stock-logs').replaceChildren(...(logs.length === 0
    ? [h('li', { class: 'empty' }, 'まだありません')]
    : logs.map((l) => {
      const info = STOCK_ITEMS[l.item] ?? { label: l.item, unit: '' };
      const text = l.type === 'refill'
        ? `補充 ${info.label} ＋${l.value.toLocaleString('ja-JP')}${info.unit}`
        : `棚卸し ${info.label} ${l.before.toLocaleString('ja-JP')}${info.unit} → ${l.value.toLocaleString('ja-JP')}${info.unit}`;
      return h('li', {}, h('span', { class: 'log-time' }, clockOf(l.at)), text);
    })));
}

// ---------- 売上 ----------

function renderSales() {
  $('day-select').replaceChildren(...(days.length === 0
    ? [h('option', { value: '' }, '記録なし')]
    : days.map((d) => h('option', { value: d.day, selected: d.day === selectedDay }, d.day))));
  const d = days.find((x) => x.day === selectedDay);
  const orders = d?.orders ?? 0;
  const cancelled = d?.cancelled ?? 0;
  $('sales-summary').replaceChildren(
    h('dt', {}, '売上'), h('dd', { class: 'sales-revenue' }, yen(d?.revenue ?? 0)),
    h('dt', {}, '会計数'), h('dd', {}, `${orders}件`),
    h('dt', {}, '取消'), h('dd', {}, `${cancelled}件`),
    h('dt', {}, '有効な注文'), h('dd', {}, `${orders - cancelled}件`));
  // メニューに無い商品（途中でメニューを変えた場合）も出す
  const ids = [...new Set([...PRODUCTS.map((p) => p.id), ...Object.keys(d?.byProduct ?? {})])];
  $('sales-products').replaceChildren(...ids.map((id) => h('tr', {},
    h('td', {}, PRODUCTS.find((p) => p.id === id)?.name ?? id),
    h('td', {}, `${d?.byProduct?.[id] ?? 0}`))));
  $('verify-sales').disabled = !d;
  $('verify-result').textContent = '';
}

$('day-select').addEventListener('change', (e) => {
  selectedDay = e.target.value;
  renderSales();
});

$('verify-sales').addEventListener('click', (e) => {
  const button = e.currentTarget;
  act(button, async () => {
    const day = selectedDay;
    const recomputed = await recomputeFromOrders(db, day);
    const diffs = compareDaily(days.find((x) => x.day === day), recomputed);
    $('verify-result').textContent = diffs.length === 0
      ? `一致しました（${day}・注文 ${recomputed.orders}件を数え直し）`
      : `食い違いがあります：${diffs.map((x) => `${x.field} 記録 ${x.stored} / 数え直し ${x.recomputed}`).join('、')}`;
    $('verify-result').className = diffs.length === 0 ? 'verify-result ok' : 'verify-result ng';
  }, errorEl, { reenable: true });
});

// ---------- 番号札 ----------

function ticketAction(t) {
  const button = (label, message, fn) => h('button', {
    type: 'button',
    onclick: (e) => { if (confirm(message)) act(e.currentTarget, fn, errorEl); },
  }, label);
  if (t.state === 'free') {
    return button('停止', `札 ${t.n} 番を使用停止にします（紛失したとき用）。会計で割り当てられなくなります。`,
      () => setTicketDisabled(db, t.n, true));
  }
  if (t.state === 'disabled') {
    return button('再開', `札 ${t.n} 番を使えるように戻します。札が手元に戻りましたか？`,
      () => setTicketDisabled(db, t.n, false));
  }
  if (t.state === 'orphan') {
    return button('解放', `札 ${t.n} 番に対応する注文が見当たりません。空きに戻しますか？`,
      () => releaseTicket(db, t.n, t.issuedAt));
  }
  return null;
}

function renderTickets() {
  const owners = activeOrders.map((o) => ({ id: o.id, ticket: o.ticket, createdAt: millisOf(o.createdAt) }));
  const board = ticketBoard(tickets, owners, settings.ticketCount);
  $('ticket-grid').replaceChildren(...board.map((t) => h('li', { class: `tk tk-${t.state}`, 'data-ticket': t.n },
    h('span', { class: 'ticket-badge tk-n' }, t.n),
    h('span', { class: 'tk-state' }, TICKET_STATE[t.state] ?? t.state),
    ticketAction(t))));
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
