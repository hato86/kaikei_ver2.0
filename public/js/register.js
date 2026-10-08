// 会計画面。ログイン → 商品・お預かり → 会計（札番号を全画面表示）→ 注文一覧・取消。

import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, collection, query, where, onSnapshot } from 'firebase/firestore';
import { db, auth, IS_EMULATOR } from './firebase.js';
import { PRODUCTS, STOCK_ITEMS, DEFAULTS } from './menu.js';
import { buildOrderItems, orderTotal, checkPayment, stockStatus } from './logic.js';
import { checkout, cancelOrder, STATUS_LABEL } from './orders.js';
import { h, yen, clockOf, messageFor } from './dom.js';

const $ = (id) => document.getElementById(id);
const QUICK_AMOUNTS = [500, 1000, 5000, 10000];

const cart = Object.fromEntries(PRODUCTS.map((p) => [p.id, 0]));
let settings = DEFAULTS;
let stock = {};
let activeOrders = [];
let busy = false;
// 会計できるのは、ブラウザがオンラインで、かつ Firestore サーバーから最新を受け取れているときだけ
const net = { browser: navigator.onLine, server: false };
let unsubscribers = [];

$('env-badge').hidden = !IS_EMULATOR;
$('emu-hint').hidden = !IS_EMULATOR;

// ---------- ログイン ----------

onAuthStateChanged(auth, (user) => {
  $('login-view').hidden = !!user;
  $('main-view').hidden = !user;
  $('bar-tools').hidden = !user;
  unsubscribers.forEach((off) => off());
  unsubscribers = [];
  if (user) startListening();
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    await signInWithEmailAndPassword(auth, $('login-email').value, $('login-password').value);
    $('login-password').value = '';
  } catch {
    $('login-error').textContent = 'ログインできませんでした。メールアドレスとパスワードを確認してください';
  }
});

$('logout').addEventListener('click', () => {
  if (confirm('ログアウトしますか？この端末でもう一度ログインが必要になります')) signOut(auth);
});

// ---------- Firestore の購読 ----------

function startListening() {
  const onError = (err) => { $('checkout-error').textContent = messageFor(err); };
  unsubscribers.push(onSnapshot(doc(db, 'config', 'app'), (s) => {
    const data = s.data() ?? {};
    settings = { ...DEFAULTS, ...data, lowStock: { ...DEFAULTS.lowStock, ...(data.lowStock ?? {}) } };
    renderStock();
  }, onError));
  unsubscribers.push(onSnapshot(doc(db, 'stock', 'current'), { includeMetadataChanges: true }, (s) => {
    net.server = !s.metadata.fromCache;
    stock = s.data() ?? {};
    renderStock();
    renderNet();
  }, onError));
  // 件数が少ない（最大で札の枚数）ので、並べ替えは手元で行う（複合インデックスを作らないため）
  const active = query(collection(db, 'orders'), where('status', 'in', ['cooking', 'ready']));
  unsubscribers.push(onSnapshot(active, (qs) => {
    activeOrders = qs.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.createdAt?.toMillis() ?? Infinity) - (b.createdAt?.toMillis() ?? Infinity));
    renderOrders();
  }, onError));
}

window.addEventListener('online', () => { net.browser = true; renderNet(); });
window.addEventListener('offline', () => { net.browser = false; renderNet(); });

const isOnline = () => net.browser && net.server;

function renderNet() {
  $('net').textContent = isOnline() ? 'オンライン' : 'オフライン：会計できません（紙で受付）';
  $('net').className = isOnline() ? 'pill net-ok' : 'pill net-ng';
  renderPayment();
}

function renderStock() {
  const st = stockStatus(stock, settings.lowStock);
  $('stock').replaceChildren(...Object.entries(STOCK_ITEMS).map(([k, info]) => h('span',
    { class: st[k].low ? 'pill low' : 'pill' },
    `${info.label} ${st[k].value.toLocaleString('ja-JP')}${info.unit}（約${st[k].portions}食）`)));
}

// ---------- 商品・カート・お預かり ----------

function renderProducts() {
  $('products').replaceChildren(...PRODUCTS.map((p) => h('button',
    { type: 'button', class: `product product-${p.id}`, 'data-product': p.id, onclick: () => { cart[p.id]++; renderCart(); } },
    h('span', { class: 'product-name' }, p.name),
    h('span', { class: 'product-note' }, p.note),
    h('span', { class: 'product-price' }, yen(p.price)))));

  $('quick').replaceChildren(
    ...QUICK_AMOUNTS.map((a) => h('button', { type: 'button', onclick: () => setPaid(a) }, a.toLocaleString('ja-JP'))),
    h('button', { type: 'button', onclick: () => setPaid(orderTotal(buildOrderItems(cart))) }, 'ピッタリ'),
  );
}

function renderCart() {
  const items = buildOrderItems(cart);
  const step = (id, d) => () => { cart[id] = Math.max(0, cart[id] + d); renderCart(); };
  $('cart').replaceChildren(...(items.length === 0
    ? [h('li', { class: 'cart-empty' }, '商品をタップして追加')]
    : items.map((it) => h('li', { class: 'cart-line', 'data-product': it.productId },
      h('span', { class: 'cart-name' }, it.name),
      h('span', { class: 'qty' },
        h('button', { type: 'button', 'aria-label': `${it.name}を1つ減らす`, onclick: step(it.productId, -1) }, '−'),
        h('span', { class: 'qty-num' }, it.qty),
        h('button', { type: 'button', 'aria-label': `${it.name}を1つ増やす`, onclick: step(it.productId, 1) }, '+')),
      h('span', { class: 'cart-sub' }, yen(it.unitPrice * it.qty))))));
  $('total').textContent = yen(orderTotal(items));
  renderPayment();
}

function paidValue() {
  const v = $('paid').value.trim();
  return v === '' ? NaN : Number(v);
}

function setPaid(amount) {
  $('paid').value = String(amount);
  renderPayment();
}

function renderPayment() {
  const items = buildOrderItems(cart);
  const paid = paidValue();
  const result = checkPayment(items, paid);
  const el = $('change');
  if (items.length === 0) {
    el.textContent = '';
    el.className = 'change';
  } else if (Number.isNaN(paid)) {
    el.textContent = 'お預かりを入力してください';
    el.className = 'change pending';
  } else if (result.ok) {
    el.textContent = `お釣り ${yen(result.change)}`;
    el.className = 'change ok';
  } else {
    el.textContent = result.error;
    el.className = 'change ng';
  }
  $('checkout').disabled = !result.ok || !isOnline() || busy;
}

function clearCart() {
  for (const k of Object.keys(cart)) cart[k] = 0;
  $('paid').value = '';
  $('checkout-error').textContent = '';
  renderCart();
}

$('paid').addEventListener('input', renderPayment);
$('clear').addEventListener('click', clearCart);

// ---------- 会計 → 番号札 ----------

$('checkout').addEventListener('click', async () => {
  busy = true;
  renderPayment();
  $('checkout-error').textContent = '';
  try {
    showTicket(await checkout(db, { ...cart }, paidValue(), { ticketCount: settings.ticketCount }));
  } catch (err) {
    $('checkout-error').textContent = messageFor(err);
  } finally {
    busy = false;
    renderPayment();
  }
});

function showTicket(r) {
  $('ticket-number').textContent = r.ticket;
  $('ticket-change').textContent = `お釣り ${yen(r.change)}`;
  $('ticket-items').replaceChildren(...r.items.map((it) => h('li', {}, `${it.name} × ${it.qty}`)));
  $('ticket-overlay').hidden = false;
  $('ticket-done').focus();
}

$('ticket-done').addEventListener('click', () => {
  $('ticket-overlay').hidden = true;
  clearCart();
});

// ---------- 注文一覧・取消 ----------

function renderOrders() {
  $('orders-count').textContent = activeOrders.length;
  $('orders-list').replaceChildren(...(activeOrders.length === 0
    ? [h('li', { class: 'orders-empty' }, '進行中の注文はありません')]
    : activeOrders.map((o) => h('li', { class: `order order-${o.status}` },
      h('span', { class: 'order-ticket' }, o.ticket),
      h('span', { class: 'order-body' },
        h('span', { class: 'order-status' }, STATUS_LABEL[o.status]),
        h('span', { class: 'order-items' }, o.items.map((it) => `${it.name}×${it.qty}`).join('、')),
        h('span', { class: 'order-meta' }, `${yen(o.total)}・${clockOf(o.createdAt)}`)),
      h('button', { type: 'button', class: 'btn-cancel', onclick: () => onCancel(o) }, '取消')))));
}

async function onCancel(o) {
  if (!confirm(`札 ${o.ticket} 番の注文（${yen(o.total)}）を取消します。\n返金してから押してください。よろしいですか？`)) return;
  try {
    await cancelOrder(db, o.id);
  } catch (err) {
    alert(messageFor(err));
  }
}

$('open-orders').addEventListener('click', () => $('orders-dialog').showModal());
$('close-orders').addEventListener('click', () => $('orders-dialog').close());

renderProducts();
renderCart();
renderNet();
