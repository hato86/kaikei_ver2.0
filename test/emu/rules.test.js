// エミュレータ上でセキュリティルールを検査する。npm run test:emu で実行する。

import { test, before, beforeEach, after } from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection,
  runTransaction, serverTimestamp, increment,
} from 'firebase/firestore';
import { buildRules, readStaffUids } from '../../tools/rules.js';

const uids = readStaffUids();
const STAFF_COLLECTIONS = ['orders', 'counters', 'stock', 'stock_logs', 'daily', 'config'];

let env;

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-kaikei', firestore: { rules: buildRules() } });
});

after(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'tickets/1'), { status: 'cooking', issuedAt: 1, updatedAt: 1 });
    for (const c of STAFF_COLLECTIONS) await setDoc(doc(db, `${c}/seed`), { v: 1 });
    await setDoc(doc(db, 'counters/ticket'), { last: 1 });
    await setDoc(doc(db, 'stock/current'), { potato_g: 1000, nugget_pcs: 100 });
  });
});

const anon = () => env.unauthenticatedContext().firestore();
const as = (uid) => env.authenticatedContext(uid).firestore();
const goodTicket = { status: 'ready', issuedAt: 2, updatedAt: 2 };

test('未ログイン: 札は読める', async () => {
  await assertSucceeds(getDoc(doc(anon(), 'tickets/1')));
  await assertSucceeds(getDocs(collection(anon(), 'tickets')));
});

test('未ログイン: 店員用コレクションは読めない', async () => {
  for (const c of STAFF_COLLECTIONS) {
    await assertFails(getDoc(doc(anon(), `${c}/seed`)));
    await assertFails(getDocs(collection(anon(), c)));
  }
});

test('未ログイン: 何も書けない', async () => {
  await assertFails(setDoc(doc(anon(), 'tickets/1'), goodTicket));
  for (const c of STAFF_COLLECTIONS) await assertFails(setDoc(doc(anon(), `${c}/x`), { v: 1 }));
});

test('許可外のログインユーザー: 札を読む以外できない', async () => {
  const db = as('stranger');
  await assertSucceeds(getDoc(doc(db, 'tickets/1')));
  await assertFails(setDoc(doc(db, 'tickets/1'), goodTicket));
  for (const c of STAFF_COLLECTIONS) {
    await assertFails(getDoc(doc(db, `${c}/seed`)));
    await assertFails(setDoc(doc(db, `${c}/x`), { v: 1 }));
  }
});

test('店員: 店員用コレクションを読み書きできる', async () => {
  const db = as(uids.staff);
  for (const c of STAFF_COLLECTIONS) {
    await assertSucceeds(getDoc(doc(db, `${c}/seed`)));
    await assertSucceeds(getDocs(collection(db, c)));
    await assertSucceeds(setDoc(doc(db, `${c}/x`), { v: 1 }));
    await assertSucceeds(updateDoc(doc(db, `${c}/seed`), { v: 2 }));
  }
});

test('店員: 札は決まった形だけ書ける', async () => {
  const db = as(uids.staff);
  await assertSucceeds(setDoc(doc(db, 'tickets/2'), { status: 'cooking', issuedAt: 1, updatedAt: 1 }));
  await assertSucceeds(updateDoc(doc(db, 'tickets/1'), { status: 'free', updatedAt: 3 }));
  await assertSucceeds(updateDoc(doc(db, 'tickets/1'), { status: 'disabled', updatedAt: 4 }));
  await assertFails(updateDoc(doc(anon(), 'tickets/1'), { status: 'free', updatedAt: 5 }));
  // 注文の中身を混ぜる / 存在しない状態 / status なし はすべて拒否
  await assertFails(setDoc(doc(db, 'tickets/3'), { status: 'cooking', issuedAt: 1, updatedAt: 1, items: ['ポテト'] }));
  await assertFails(setDoc(doc(db, 'tickets/3'), { status: 'served', issuedAt: 1, updatedAt: 1 }));
  await assertFails(setDoc(doc(db, 'tickets/3'), { issuedAt: 1, updatedAt: 1 }));
});

test('削除はアプリからは誰もできない', async () => {
  for (const db of [anon(), as('stranger'), as(uids.staff)]) {
    for (const c of STAFF_COLLECTIONS) await assertFails(deleteDoc(doc(db, `${c}/seed`)));
    await assertFails(deleteDoc(doc(db, 'tickets/1')));
  }
});

test('ルールに無いコレクションは店員でも触れない', async () => {
  const db = as(uids.staff);
  await assertFails(getDoc(doc(db, 'misc/x')));
  await assertFails(setDoc(doc(db, 'misc/x'), { v: 1 }));
});

test('店員: 会計1回分のトランザクションが通る', async () => {
  const db = as(uids.staff);
  await assertSucceeds(runTransaction(db, async (tx) => {
    const counter = await tx.get(doc(db, 'counters/ticket'));
    const n = counter.data().last + 1;
    await tx.get(doc(db, `tickets/${n}`));
    tx.set(doc(collection(db, 'orders')), { ticket: n, total: 400, status: 'cooking', createdAt: serverTimestamp() });
    tx.set(doc(db, `tickets/${n}`), { status: 'cooking', issuedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    tx.update(doc(db, 'counters/ticket'), { last: n });
    tx.update(doc(db, 'stock/current'), { potato_g: increment(-130) });
    tx.set(doc(db, 'daily/2026-10-31'), { revenue: increment(400), orders: increment(1) }, { merge: true });
  }));
});

test('お客さん用の一覧: 誰でも読めて、書けるのは店員だけ・決まった形だけ', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'board/current'), { tickets: {}, updatedAt: 1 });
  });
  await assertSucceeds(getDoc(doc(anon(), 'board/current')));
  await assertFails(setDoc(doc(anon(), 'board/current'), { tickets: {}, updatedAt: 2 }));
  await assertFails(setDoc(doc(as('stranger'), 'board/current'), { tickets: {}, updatedAt: 2 }));
  const db = as(uids.staff);
  await assertSucceeds(setDoc(doc(db, 'board/current'), { tickets: { 1: { s: 'cooking', at: 1 } }, updatedAt: 2 }));
  await assertFails(setDoc(doc(db, 'board/current'), { tickets: {}, updatedAt: 3, orders: [] })); // 余計な項目
  await assertFails(setDoc(doc(db, 'board/current'), { tickets: 'x', updatedAt: 3 })); // 形が違う
  await assertFails(setDoc(doc(db, 'board/other'), { tickets: {}, updatedAt: 3 })); // current 以外
  await assertFails(deleteDoc(doc(db, 'board/current')));
});
