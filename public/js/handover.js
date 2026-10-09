// 受け渡し画面。お客さんが持ってきた札の番号と照合して渡し、「提供済（札回収）」を押す。

import { db } from './firebase.js';
import { markServed, undoServed } from './orders.js';
import { h, act, messageFor } from './dom.js';
import { setupStaffLogin, connectionPill } from './staff-login.js';
import { watchActiveOrders, millisOf } from './active-orders.js';

const $ = (id) => document.getElementById(id);
const RECENT_MAX = 5;

let orders = [];
// この端末で提供済にした注文（新しい順）。押し間違いを戻すため。再読み込みすると消える
let recent = [];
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

const itemsText = (items) => (items ?? []).map((it) => `${it.name}×${it.qty}`).join('、');

async function serve(o) {
  await markServed(db, o.id);
  recent = [{ id: o.id, ticket: o.ticket, items: o.items }, ...recent].slice(0, RECENT_MAX);
  render();
}

// ---------- 提供済の確認（押し間違いで、まだ渡していない注文を消さないため） ----------

let serveTarget = null;

function openServeDialog(o) {
  serveTarget = o;
  $('serve-number').textContent = o.ticket;
  $('serve-items').replaceChildren(...(o.items ?? []).map((it) => h('li', {}, `${it.name} × ${it.qty}`)));
  $('serve-ok').textContent = `${o.ticket}番を提供済にする`;
  $('serve-ok').disabled = false;
  $('serve-error').textContent = '';
  $('serve-dialog').showModal();
  $('serve-cancel').focus(); // Enter を押しても確定しないよう「やめる」に焦点を置く
}

$('serve-cancel').addEventListener('click', () => $('serve-dialog').close());

$('serve-ok').addEventListener('click', (e) => {
  const o = serveTarget;
  act(e.currentTarget, async () => {
    await serve(o);
    $('serve-dialog').close();
  }, $('serve-error'), { reenable: true });
});

async function unserve(r) {
  await undoServed(db, r.id);
  recent = recent.filter((x) => x.id !== r.id);
  render();
}

function render() {
  // 呼び出した順（調理完了が早い順）に並べる
  const ready = orders.filter((o) => o.status === 'ready')
    .sort((a, b) => millisOf(a.readyAt) - millisOf(b.readyAt));
  const cooking = orders.filter((o) => o.status === 'cooking');

  $('ready').replaceChildren(...(ready.length === 0
    ? [h('p', { class: 'empty' }, 'お渡し待ちはありません')]
    : ready.map((o) => h('article', { class: 'hand-card', 'data-order': o.id },
      h('span', { class: 'ticket-badge hand-ticket' }, o.ticket),
      h('ul', { class: 'cook-items' }, (o.items ?? []).map((it) => h('li', {}, `${it.name} × ${it.qty}`))),
      h('button', {
        type: 'button',
        class: 'btn-primary btn-wide btn-served',
        onclick: () => openServeDialog(o),
      }, '提供済（札回収）')))));

  $('cooking').replaceChildren(...(cooking.length === 0
    ? [h('li', { class: 'empty' }, 'なし')]
    : cooking.map((o) => h('li', { class: 'chip' }, h('span', { class: 'ticket-badge' }, o.ticket)))));

  $('recent').replaceChildren(...(recent.length === 0
    ? [h('li', { class: 'empty' }, 'まだありません')]
    : recent.map((r) => h('li', { class: 'chip', 'data-order': r.id },
      h('span', { class: 'ticket-badge' }, r.ticket),
      h('span', { class: 'chip-text' }, itemsText(r.items)),
      h('button', {
        type: 'button',
        onclick: (e) => act(e.currentTarget, () => unserve(r), errorEl),
      }, '戻す')))));
}
