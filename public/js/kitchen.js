// 調理画面。調理待ちを古い順に並べ、「調理完了」でお客さんを呼び出す（お渡しできます）。

import { db } from './firebase.js';
import { STOCK_ITEMS } from './menu.js';
import { cookingSummary, kitchenLine } from './logic.js';
import { markReady, undoReady } from './orders.js';
import { h, clockOf, act, messageFor } from './dom.js';
import { setupStaffLogin, connectionPill } from './staff-login.js';
import { watchActiveOrders, millisOf } from './active-orders.js';

const $ = (id) => document.getElementById(id);
const LATE_MINUTES = 10; // これ以上待たせている注文は赤くする

let orders = [];
let unsubscribe = () => {};
const net = connectionPill($('net'), 'オフライン：操作できません');
const errorEl = $('action-error');

setupStaffLogin((user) => {
  unsubscribe();
  unsubscribe = () => {};
  if (user) {
    unsubscribe = watchActiveOrders(db, (o) => { orders = o; render(); },
      (err) => { errorEl.textContent = messageFor(err); }, net.setServer);
  }
});

function minutesWaiting(o) {
  const ms = millisOf(o.createdAt);
  return Number.isFinite(ms) ? Math.floor((Date.now() - ms) / 60000) : 0;
}

// 例: ['ナゲット 24個', 'ポテト 130g×2・90g×3']
function summaryTexts(sum) {
  return Object.entries(STOCK_ITEMS).map(([k, s]) => {
    if (s.kitchen === 'total') return `${s.label} ${sum[k]}${s.unit}`;
    const portions = Object.entries(sum[k])
      .sort((a, b) => Number(b[0]) - Number(a[0]))
      .map(([amount, n]) => `${amount}${s.unit}×${n}`);
    return `${s.label} ${portions.length ? portions.join('・') : 'なし'}`;
  });
}

function cookCard(o) {
  const mins = minutesWaiting(o);
  return h('article', { class: mins >= LATE_MINUTES ? 'cook-card late' : 'cook-card', 'data-order': o.id },
    h('div', { class: 'cook-head' },
      h('span', { class: 'ticket-badge cook-ticket' }, o.ticket),
      h('span', { class: 'cook-time' }, `${clockOf(o.createdAt)} 受付・${mins}分`)),
    h('ul', { class: 'cook-items' }, (o.items ?? []).map((it) => h('li', {}, kitchenLine(it)))),
    h('button', { type: 'button', class: 'btn-primary btn-wide', onclick: () => openReadyDialog(o) }, '調理完了'));
}

// ---------- 調理完了の確認（押し間違いで呼び出さないため） ----------

let readyTarget = null;

function openReadyDialog(o) {
  readyTarget = o;
  $('ready-number').textContent = o.ticket;
  $('ready-items').replaceChildren(...(o.items ?? []).map((it) => h('li', {}, kitchenLine(it))));
  $('ready-ok').textContent = `${o.ticket}番を呼び出す`;
  $('ready-ok').disabled = false;
  $('ready-error').textContent = '';
  $('ready-dialog').showModal();
  $('ready-cancel').focus(); // Enter を押しても呼び出さないよう「やめる」に焦点を置く
}

$('ready-cancel').addEventListener('click', () => $('ready-dialog').close());

$('ready-ok').addEventListener('click', (e) => {
  const o = readyTarget;
  act(e.currentTarget, async () => {
    await markReady(db, o.id);
    $('ready-dialog').close();
  }, $('ready-error'), { reenable: true });
});

function render() {
  const cooking = orders.filter((o) => o.status === 'cooking');
  const ready = orders.filter((o) => o.status === 'ready');
  $('summary').replaceChildren(
    h('span', { class: 'sum-count' }, `調理待ち ${cooking.length}件`),
    ...summaryTexts(cookingSummary(cooking)).map((t) => h('span', { class: 'sum-item' }, t)));
  $('cooking').replaceChildren(...(cooking.length === 0
    ? [h('p', { class: 'empty' }, '調理待ちはありません')]
    : cooking.map(cookCard)));
  $('ready').replaceChildren(...(ready.length === 0
    ? [h('li', { class: 'empty' }, 'なし')]
    : ready.map((o) => h('li', { class: 'chip', 'data-order': o.id },
      h('span', { class: 'ticket-badge' }, o.ticket),
      h('button', {
        type: 'button',
        onclick: (e) => act(e.currentTarget, () => undoReady(db, o.id), errorEl),
      }, '調理中に戻す')))));
}

setInterval(render, 30 * 1000); // 待ち時間の表示を更新する
