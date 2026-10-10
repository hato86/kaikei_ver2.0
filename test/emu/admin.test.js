// 管理画面の書き込み・集計をエミュレータで検査する。店員としてセキュリティルールも通す。

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, collection, Timestamp } from 'firebase/firestore';
import { buildRules, readStaffUids } from '../../tools/rules.js';
import { checkout, cancelOrder, markReady, markServed } from '../../public/js/orders.js';
import {
  refillStock, countStock, setTicketDisabled, releaseTicket, saveSettings, recomputeFromOrders, rebuildBoard,
  resetTicketCounter,
} from '../../public/js/admin-ops.js';
import { compareDaily } from '../../public/js/logic.js';
import { readBoardAndTickets } from '../helpers/board.js';

const NOW = new Date('2026-10-31T03:00:00Z');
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

async function logs() {
  let list;
  await env.withSecurityRulesDisabled(async (ctx) => {
    list = (await getDocs(collection(ctx.firestore(), 'stock_logs'))).docs.map((d) => d.data());
  });
  return list;
}

test('補充は加算して記録を残す', async () => {
  await refillStock(db, 'potato_g', 500);
  assert.deepEqual(await read('stock/current'), { potato_g: 1500, nugget_pcs: 100 });
  const [log] = await logs();
  assert.deepEqual([log.type, log.item, log.value], ['refill', 'potato_g', 500]);
  assert.ok(log.at);
  await assert.rejects(refillStock(db, 'potato_g', 0), /1 以上/);
  await assert.rejects(refillStock(db, 'karaage', 5), /在庫の種類/);
});

test('棚卸しは上書きして、直す前の値も記録に残す', async () => {
  await countStock(db, 'nugget_pcs', 87);
  assert.deepEqual(await read('stock/current'), { potato_g: 1000, nugget_pcs: 87 });
  const [log] = await logs();
  assert.deepEqual([log.type, log.item, log.value, log.before], ['count', 'nugget_pcs', 87, 100]);
  await assert.rejects(countStock(db, 'nugget_pcs', -1), /0 以上/);
});

test('使用停止した札は会計で飛ばされ、再開すると使われる', async () => {
  await seed({ 'counters/ticket': { last: 6 } });
  await setTicketDisabled(db, 7, true);
  assert.equal((await read('tickets/7')).status, 'disabled');
  const r1 = await checkout(db, { potato: 1 }, 400, { now: NOW, ticketCount: 8 });
  assert.equal(r1.ticket, 8); // 7 は停止中なので飛ばす

  await setTicketDisabled(db, 7, false);
  assert.equal((await read('tickets/7')).status, 'free');
  await seed({ 'counters/ticket': { last: 6 } });
  const r2 = await checkout(db, { potato: 1 }, 400, { now: NOW, ticketCount: 8 });
  assert.equal(r2.ticket, 7);
});

test('番号を1番に戻すと、次の会計は1番から空いている札を使う', async () => {
  await seed({ 'counters/ticket': { last: 30 } });
  const r1 = await checkout(db, { potato: 1 }, 400, { now: NOW, ticketCount: 50 });
  assert.equal(r1.ticket, 31);

  await resetTicketCounter(db);
  assert.deepEqual(await read('counters/ticket'), { last: 0 });
  const r2 = await checkout(db, { potato: 1 }, 400, { now: NOW, ticketCount: 50 });
  assert.equal(r2.ticket, 1);

  // 使用中の札（1番）が残ったまま戻しても、重ならずに次の空き（2番）を使う
  await resetTicketCounter(db);
  const r3 = await checkout(db, { potato: 1 }, 400, { now: NOW, ticketCount: 50 });
  assert.equal(r3.ticket, 2);
});

test('使用中の札は停止できず、停止していない札は再開できない', async () => {
  const r = await checkout(db, { potato: 1 }, 400, { now: NOW });
  await assert.rejects(setTicketDisabled(db, r.ticket, true), /使用中なので停止できません/);
  assert.equal((await read(`tickets/${r.ticket}`)).status, 'cooking');
  await assert.rejects(setTicketDisabled(db, 9, false), /停止していません/);
});

test('解放は、画面で見た発行時刻と一致するときだけ空きに戻す', async () => {
  const issued = Timestamp.fromMillis(1791470000000);
  await seed({ 'tickets/5': { status: 'ready', issuedAt: issued, updatedAt: issued } });
  await assert.rejects(releaseTicket(db, 5, 123), /状態が変わりました/);
  assert.equal((await read('tickets/5')).status, 'ready');
  await releaseTicket(db, 5, issued.toMillis());
  assert.equal((await read('tickets/5')).status, 'free');
  await assert.rejects(releaseTicket(db, 5, issued.toMillis()), /状態が変わりました/); // もう空き
});

test('設定は config/app に保存される', async () => {
  await saveSettings(db, { ticketCount: 30, lowStock: { potato_g: 1000, nugget_pcs: 40 } });
  assert.deepEqual(await read('config/app'), { ticketCount: 30, lowStock: { potato_g: 1000, nugget_pcs: 40 } });
});

test('売上の記録（会計ごとの足し引き）と、注文からの数え直しが一致する', async () => {
  const a = await checkout(db, { potato: 2, set: 1 }, 2000, { now: NOW }); // 1400
  const b = await checkout(db, { nugget: 3, set: 2 }, 2400, { now: NOW }); // 2400 → 取消
  const c = await checkout(db, { nugget: 1 }, 400, { now: NOW }); //         400 → 提供済
  await cancelOrder(db, b.orderId);
  await markReady(db, c.orderId);
  await markServed(db, c.orderId);
  await checkout(db, { potato: 1 }, 400, { now: new Date('2026-11-01T03:00:00Z') }); // 別の日

  const recomputed = await recomputeFromOrders(db, DAY);
  assert.deepEqual(recomputed, { revenue: 1800, orders: 3, cancelled: 1, byProduct: { potato: 2, set: 1, nugget: 1 } });
  assert.deepEqual(compareDaily(await read(`daily/${DAY}`), recomputed), []);
  assert.equal(a.total + c.total, 1800);
});

test('解放すると一覧からも消え、食い違った一覧は作り直しで札と一致する', async () => {
  const r = await checkout(db, { potato: 1 }, 400, { now: NOW }); // 札1 = 調理中（一覧にも出る）
  const issued = Timestamp.fromMillis(1791470000000);
  await seed({ 'tickets/5': { status: 'ready', issuedAt: issued, updatedAt: issued } });
  // 一覧に「札5」と「札のない9」を足して、わざと食い違わせる
  await env.withSecurityRulesDisabled(async (ctx) => {
    const { setDoc: set, doc: d } = await import('firebase/firestore');
    await set(d(ctx.firestore(), 'board/current'), {
      tickets: { 5: { s: 'ready', at: issued }, 9: { s: 'cooking', at: issued } },
    }, { merge: true });
  });
  await releaseTicket(db, 5, issued.toMillis());
  let { board, expected } = await readBoardAndTickets(env);
  assert.equal(board['5'], undefined); // 解放で一覧からも消えた
  assert.ok(board['9']); // 札のない 9 は残っている（食い違い）
  assert.notDeepEqual(board, expected);

  await rebuildBoard(db);
  ({ board, expected } = await readBoardAndTickets(env));
  assert.deepEqual(board, expected);
  assert.deepEqual(Object.keys(board), [String(r.ticket)]);
});
