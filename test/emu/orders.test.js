// 会計・取消のトランザクションをエミュレータで検査する。店員としてセキュリティルールも通す。
// 期待値は手計算。メニュー: ポテト400円/130g、ナゲット400円/5個、セット600円/90g+3個

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, collection, Timestamp } from 'firebase/firestore';
import { buildRules, readStaffUids } from '../../tools/rules.js';
import {
  checkout, checkoutSession, cancelOrder, markReady, undoReady, markServed, undoServed,
} from '../../public/js/orders.js';
import { readBoardAndTickets } from '../helpers/board.js';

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

  await cancelOrder(db, r.orderId); // 2回目は何もしない
  assert.deepEqual(await read('stock/current'), { potato_g: 1000, nugget_pcs: 100 });
  assert.equal((await read(`daily/${DAY}`)).cancelled, 1);
});

test('同じ会計が2回届いても（通信のやり直し）、売上・在庫・札は1回分だけ', async () => {
  const r1 = await checkout(db, { potato: 1 }, 1000, { now: NOW, orderId: 'retry-1' });
  const r2 = await checkout(db, { potato: 1 }, 1000, { now: NOW, orderId: 'retry-1' });
  assert.equal(r1.ticket, 1);
  assert.equal(r2.ticket, 1); // 2回目は1回目の札番号を返す
  assert.deepEqual(await read('stock/current'), { potato_g: 870, nugget_pcs: 100 });
  const daily = await read(`daily/${DAY}`);
  assert.equal(daily.revenue, 400);
  assert.equal(daily.orders, 1);
  assert.equal((await read('counters/ticket')).last, 1);
  assert.equal((await read('tickets/2'))?.status ?? 'free', 'free');
});

// 会計画面の押し直し。1回目はサーバーで成功したのに返事が届かず、画面にはエラーが出た、という場面を作る。
function lostReplyOnce() {
  let calls = 0;
  return async (...args) => {
    const r = await checkout(...args);
    calls += 1;
    if (calls === 1) throw new Error('通信が切れました');
    return r;
  };
}

test('エラーのあとで同じカートのまま押し直しても、売上・在庫・札は1回分だけ', async () => {
  const session = checkoutSession(db, lostReplyOnce());
  await assert.rejects(session.submit({ potato: 1 }, 1000, { now: NOW }), /通信が切れました/);
  const r = await session.submit({ potato: 1 }, 1000, { now: NOW });
  assert.equal(r.ticket, 1); // 1回目に割り当てた札を返す
  assert.equal(await countOrders(), 1);
  assert.deepEqual(await read('stock/current'), { potato_g: 870, nugget_pcs: 100 });
  const daily = await read(`daily/${DAY}`);
  assert.equal(daily.revenue, 400);
  assert.equal(daily.orders, 1);
  assert.equal((await read('counters/ticket')).last, 1);
});

test('会計が済んだら、次の同じ内容の会計は別の注文になる', async () => {
  const session = checkoutSession(db);
  const r1 = await session.submit({ potato: 1 }, 400, { now: NOW });
  const r2 = await session.submit({ potato: 1 }, 400, { now: NOW });
  assert.deepEqual([r1.ticket, r2.ticket], [1, 2]);
  assert.equal(await countOrders(), 2);
});

test('エラーのあとでカートを変えて押したら、別の注文になる', async () => {
  const session = checkoutSession(db, lostReplyOnce());
  await assert.rejects(session.submit({ potato: 1 }, 1000, { now: NOW }), /通信が切れました/);
  const r = await session.submit({ nugget: 1 }, 1000, { now: NOW });
  assert.equal(r.ticket, 2);
  assert.equal(await countOrders(), 2);
});

test('エラーのあとでカートを空にしたら（reset）、次は別の注文になる', async () => {
  const session = checkoutSession(db, lostReplyOnce());
  await assert.rejects(session.submit({ potato: 1 }, 1000, { now: NOW }), /通信が切れました/);
  session.reset();
  const r = await session.submit({ potato: 1 }, 1000, { now: NOW });
  assert.equal(r.ticket, 2);
  assert.equal(await countOrders(), 2);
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

test('調理完了 → 提供済: 注文と札が一緒に進み、在庫と売上は変わらない', async () => {
  const r = await checkout(db, { set: 1 }, 600, { now: NOW });
  const stockAfterCheckout = await read('stock/current');
  const dailyAfterCheckout = await read(`daily/${DAY}`);

  await markReady(db, r.orderId);
  let order = await read(`orders/${r.orderId}`);
  assert.equal(order.status, 'ready');
  assert.ok(order.readyAt);
  assert.equal((await read('tickets/1')).status, 'ready');

  await markServed(db, r.orderId);
  order = await read(`orders/${r.orderId}`);
  assert.equal(order.status, 'served');
  assert.ok(order.servedAt);
  assert.equal((await read('tickets/1')).status, 'free');

  assert.deepEqual(await read('stock/current'), stockAfterCheckout);
  assert.deepEqual(await read(`daily/${DAY}`), dailyAfterCheckout);
});

test('戻す: お渡しできます → 調理中、提供済 → お渡しできます', async () => {
  const r = await checkout(db, { potato: 1 }, 400, { now: NOW });
  await markReady(db, r.orderId);
  await undoReady(db, r.orderId);
  assert.equal((await read(`orders/${r.orderId}`)).status, 'cooking');
  assert.equal((await read(`orders/${r.orderId}`)).readyAt, null);
  assert.equal((await read('tickets/1')).status, 'cooking');

  await markReady(db, r.orderId);
  await markServed(db, r.orderId);
  await undoServed(db, r.orderId);
  assert.equal((await read(`orders/${r.orderId}`)).status, 'ready');
  assert.equal((await read('tickets/1')).status, 'ready');
});

test('順番を飛ばす操作はエラーで何も変わらず、二重に押しても1回分だけ', async () => {
  const r = await checkout(db, { potato: 1 }, 400, { now: NOW });
  await assert.rejects(markServed(db, r.orderId), /「調理中」なので「提供済」にできません/);
  await undoReady(db, r.orderId); // もう調理中なので何もしない
  assert.equal((await read(`orders/${r.orderId}`)).status, 'cooking');
  await markReady(db, r.orderId);
  const readyAt = (await read(`orders/${r.orderId}`)).readyAt;
  await markReady(db, r.orderId); // 別の端末が同時に押した・通信のやり直し
  assert.ok((await read(`orders/${r.orderId}`)).readyAt.isEqual(readyAt)); // 1回目のまま
  assert.equal((await read('tickets/1')).status, 'ready');
  await cancelOrder(db, r.orderId);
  await assert.rejects(markServed(db, r.orderId), /「取消」なので/);
  assert.equal((await read(`orders/${r.orderId}`)).status, 'cancelled');
  assert.equal((await read('tickets/1')).status, 'free');
});

test('札が次の注文に渡っていたら、提供済は戻せない', async () => {
  // 札が1枚だけの店で、1人目に提供 → 2人目が同じ札を受け取る
  const first = await checkout(db, { potato: 1 }, 400, { now: NOW, ticketCount: 1 });
  await markReady(db, first.orderId);
  await markServed(db, first.orderId);
  const second = await checkout(db, { nugget: 1 }, 400, { now: NOW, ticketCount: 1 });
  assert.equal(second.ticket, 1);

  await assert.rejects(undoServed(db, first.orderId), /札 1 番はもう次の注文に使われているので戻せません/);
  assert.equal((await read(`orders/${first.orderId}`)).status, 'served');
  assert.equal((await read('tickets/1')).status, 'cooking'); // 2人目の札はそのまま
});

test('札が別の注文に渡っていたら、調理完了でも札には触らない', async () => {
  const r = await checkout(db, { potato: 1 }, 400, { now: NOW });
  const other = { status: 'cooking', issuedAt: Timestamp.fromMillis(1), updatedAt: Timestamp.fromMillis(1) };
  await seed({ 'tickets/1': other });
  await markReady(db, r.orderId);
  assert.equal((await read(`orders/${r.orderId}`)).status, 'ready');
  assert.equal((await read('tickets/1')).status, 'cooking');
});

test('お客さん用の一覧（まとめ表）は、どの操作のあとも札と一致する', async () => {
  const check = async (label) => {
    const { board, expected } = await readBoardAndTickets(env);
    assert.deepEqual(board, expected, label);
    return board;
  };
  const a = await checkout(db, { potato: 1 }, 400, { now: NOW });
  const b = await checkout(db, { nugget: 1 }, 400, { now: NOW });
  let board = await check('会計2件');
  assert.deepEqual(Object.keys(board).sort(), ['1', '2']);
  assert.equal(board['1'].s, 'cooking');
  await markReady(db, a.orderId);
  board = await check('調理完了');
  assert.equal(board['1'].s, 'ready');
  await undoReady(db, a.orderId);
  board = await check('調理中に戻す');
  assert.equal(board['1'].s, 'cooking');
  await markReady(db, a.orderId);
  await markServed(db, a.orderId);
  board = await check('提供済');
  assert.equal(board['1'], undefined);
  await undoServed(db, a.orderId);
  board = await check('提供済を戻す');
  assert.equal(board['1'].s, 'ready');
  await cancelOrder(db, b.orderId);
  board = await check('取消');
  assert.deepEqual(Object.keys(board), ['1']);
});
