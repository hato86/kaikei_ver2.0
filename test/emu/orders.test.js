// 会計・取消のトランザクションをエミュレータで検査する。店員としてセキュリティルールも通す。
// 期待値は手計算。メニュー: ポテト400円/130g、ナゲット400円/5個、セット600円/90g+3個

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, collection, Timestamp } from 'firebase/firestore';
import { buildRules, readStaffUids } from '../../tools/rules.js';
import { checkout, cancelOrder } from '../../public/js/orders.js';

const NOW = new Date('2026-10-31T03:00:00Z'); // JST 12:00
const DAY = '2026-10-31';

let env;
let db;

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-kaikei', firestore: { rules: buildRules() } });
});

after(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seed({ 'stock/current': { potato_g: 1000, nugget_pcs: 100 } });
  db = env.authenticatedContext(readStaffUids().staff).firestore();
});

async function seed(docs) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const [path, data] of Object.entries(docs)) await setDoc(doc(ctx.firestore(), path), data);
  });
}

async function read(path) {
  let data;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const s = await getDoc(doc(ctx.firestore(), path));
    data = s.exists() ? s.data() : undefined;
  });
  return data;
}

async function countOrders() {
  let n;
  await env.withSecurityRulesDisabled(async (ctx) => {
    n = (await getDocs(collection(ctx.firestore(), 'orders'))).size;
  });
  return n;
}

test('会計1回: 注文・札・カウンタ・在庫・売上がそろって書かれる', async () => {
  const r = await checkout(db, { potato: 2, set: 1 }, 2000, { now: NOW });
  assert.deepEqual([r.ticket, r.total, r.change], [1, 1400, 600]);

  const order = await read(`orders/${r.orderId}`);
  assert.equal(order.ticket, 1);
  assert.equal(order.total, 1400);
  assert.equal(order.paid, 2000);
  assert.equal(order.status, 'cooking');
  assert.equal(order.businessDay, DAY);
  assert.deepEqual(order.usage, { potato_g: 350, nugget_pcs: 3 });
  assert.equal(order.items.length, 2);

  const ticket = await read('tickets/1');
  assert.equal(ticket.status, 'cooking');
  // 取消・提供済の取り消しはこの一致を前提にしている
  assert.ok(ticket.issuedAt.isEqual(order.createdAt), 'issuedAt と createdAt が同じ時刻');

  assert.deepEqual(await read('counters/ticket'), { last: 1 });
  assert.deepEqual(await read('stock/current'), { potato_g: 650, nugget_pcs: 97 });
  assert.deepEqual(await read(`daily/${DAY}`), { revenue: 1400, orders: 1, byProduct: { potato: 2, set: 1 } });
});

test('札は実データ上で循環し、使用中を飛ばす', async () => {
  await seed({
    'counters/ticket': { last: 49 },
    'tickets/50': { status: 'cooking', issuedAt: 1, updatedAt: 1 },
    'tickets/1': { status: 'ready', issuedAt: 1, updatedAt: 1 },
    'tickets/2': { status: 'free', issuedAt: 1, updatedAt: 1 },
  });
  const r1 = await checkout(db, { nugget: 1 }, 400, { now: NOW });
  const r2 = await checkout(db, { nugget: 1 }, 400, { now: NOW });
  assert.deepEqual([r1.ticket, r2.ticket], [2, 3]);
});

test('空き札がなければエラーで、何も書かれない', async () => {
  const busy = { status: 'cooking', issuedAt: 1, updatedAt: 1 };
  await seed({ 'counters/ticket': { last: 3 }, 'tickets/1': busy, 'tickets/2': busy, 'tickets/3': busy });
  await assert.rejects(checkout(db, { potato: 1 }, 400, { now: NOW, ticketCount: 3 }), /空き札がありません/);
  assert.equal(await countOrders(), 0);
  assert.deepEqual(await read('counters/ticket'), { last: 3 });
  assert.deepEqual(await read('stock/current'), { potato_g: 1000, nugget_pcs: 100 });
  assert.equal(await read(`daily/${DAY}`), undefined);
});

test('お預かり不足はエラーで、何も書かれない', async () => {
  await assert.rejects(checkout(db, { set: 2 }, 1000, { now: NOW }), /200 円足りません/);
  assert.equal(await countOrders(), 0);
  assert.equal(await read('counters/ticket'), undefined);
});

test('取消で札・在庫・売上が戻り、二重には戻らない', async () => {
  const r = await checkout(db, { nugget: 3, set: 2 }, 2400, { now: NOW }); // 2400円, ポテト180g, ナゲット21個
  assert.deepEqual(await read('stock/current'), { potato_g: 820, nugget_pcs: 79 });

  await cancelOrder(db, r.orderId);
  const order = await read(`orders/${r.orderId}`);
  assert.equal(order.status, 'cancelled');
  assert.ok(order.cancelledAt);
  assert.equal((await read('tickets/1')).status, 'free');
  assert.deepEqual(await read('stock/current'), { potato_g: 1000, nugget_pcs: 100 });
  assert.deepEqual(await read(`daily/${DAY}`), {
    revenue: 0, orders: 1, cancelled: 1, byProduct: { nugget: 0, set: 0 },
  });

  await assert.rejects(cancelOrder(db, r.orderId), /取消できません（取消）/);
  assert.deepEqual(await read('stock/current'), { potato_g: 1000, nugget_pcs: 100 });
  assert.equal((await read(`daily/${DAY}`)).cancelled, 1);
});

test('提供済の注文は取消できない', async () => {
  await seed({ 'orders/x': { status: 'served', ticket: 5 } });
  await assert.rejects(cancelOrder(db, 'x'), /取消できません（提供済）/);
});

test('取消しても、別の注文に渡った札は解放しない', async () => {
  const r = await checkout(db, { potato: 1 }, 400, { now: NOW });
  const other = { status: 'cooking', issuedAt: Timestamp.fromMillis(1), updatedAt: Timestamp.fromMillis(1) };
  await seed({ 'tickets/1': other }); // 強制解放 → 別の注文に再割り当てされた状態
  await cancelOrder(db, r.orderId);
  assert.equal((await read('tickets/1')).status, 'cooking');
  assert.equal((await read(`orders/${r.orderId}`)).status, 'cancelled');
});

test('同時に3件会計しても札がかぶらない', async () => {
  const rs = await Promise.all([1, 2, 3].map(() => checkout(db, { potato: 1 }, 400, { now: NOW })));
  assert.deepEqual(rs.map((r) => r.ticket).sort((a, b) => a - b), [1, 2, 3]);
  assert.deepEqual(await read('stock/current'), { potato_g: 610, nugget_pcs: 100 });
  const daily = await read(`daily/${DAY}`);
  assert.deepEqual([daily.orders, daily.revenue], [3, 1200]);
});
