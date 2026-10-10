// 管理画面の書き込み・集計。在庫の補充と棚卸し、札の使用停止と解放、設定、売上の数え直し。
// 'firebase/firestore' はブラウザでは import map で CDN に、テストでは npm の firebase に解決される。

import {
  doc, collection, query, where, getDocs, runTransaction, writeBatch, setDoc, serverTimestamp, increment,
} from 'firebase/firestore';
import { STOCK_ITEMS } from './menu.js';
import { recomputeDaily } from './logic.js';
import { boardRemove } from './orders.js';

function checkItem(item) {
  if (!STOCK_ITEMS[item]) throw new Error(`在庫の種類が不正です: ${item}`);
}

// 補充（＋N）。加算なので、同時に会計が入っても数がずれない。
export async function refillStock(db, item, amount) {
  checkItem(item);
  if (!Number.isInteger(amount) || amount <= 0) throw new Error('補充する量は 1 以上の整数で入力してください');
  const batch = writeBatch(db);
  batch.set(doc(db, 'stock', 'current'), { [item]: increment(amount) }, { merge: true });
  batch.set(doc(collection(db, 'stock_logs')), { type: 'refill', item, value: amount, at: serverTimestamp() });
  await batch.commit();
}

// 棚卸し（＝N）。実物を数えた値で上書きし、直す前の値も記録に残す。
export async function countStock(db, item, value) {
  checkItem(item);
  if (!Number.isInteger(value) || value < 0) throw new Error('数えた量は 0 以上の整数で入力してください');
  const ref = doc(db, 'stock', 'current');
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    const before = s.exists() ? (s.data()[item] ?? 0) : 0;
    tx.set(ref, { [item]: value }, { merge: true });
    tx.set(doc(collection(db, 'stock_logs')), { type: 'count', item, value, before, at: serverTimestamp() });
  });
}

// 使用停止（紛失した札を会計で割り当てないようにする）。空いている札だけ止められる。
// 再開すると空きに戻る。issuedAt は残す（前に持っていた人のお客さんページの判定に使うため）。
export async function setTicketDisabled(db, n, disabled) {
  const ref = doc(db, 'tickets', String(n));
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    const status = s.exists() ? s.data().status : 'free';
    if (disabled) {
      if (status !== 'free') throw new Error(`札 ${n} 番は使用中なので停止できません。受け渡しが済んでから停止してください`);
      tx.set(ref, { status: 'disabled', issuedAt: s.exists() ? (s.data().issuedAt ?? null) : null, updatedAt: serverTimestamp() });
    } else {
      if (status !== 'disabled') throw new Error(`札 ${n} 番は停止していません`);
      tx.update(ref, { status: 'free', updatedAt: serverTimestamp() });
    }
  });
}

// 解放（使用中なのに持ち主の注文が無い札を空きに戻す）。
// 画面で見た発行時刻と違えば（その間に会計で使われた等）、何もせずにエラーにする。
export async function releaseTicket(db, n, expectedIssuedAt) {
  const ref = doc(db, 'tickets', String(n));
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    const t = s.exists() ? s.data() : null;
    const same = t && (t.status === 'cooking' || t.status === 'ready') && (t.issuedAt?.toMillis() ?? null) === expectedIssuedAt;
    if (!same) throw new Error(`札 ${n} 番の状態が変わりました。画面を確認してからやり直してください`);
    tx.update(ref, { status: 'free', updatedAt: serverTimestamp() });
    boardRemove(tx, db, n);
  });
}

// 番号を1番に戻す（次の会計は1番から、空いている札を順に探す）。
// 使用中・停止中の札はこれまでどおり飛ばされるので、注文が残っていても番号は重ならない。
export async function resetTicketCounter(db) {
  await setDoc(doc(db, 'counters', 'ticket'), { last: 0 });
}

// お客さん用の一覧（まとめ表）を、札（tickets）から作り直す。表示がおかしいときの修復用。
export async function rebuildBoard(db) {
  const qs = await getDocs(query(collection(db, 'tickets'), where('status', 'in', ['cooking', 'ready'])));
  const tickets = Object.fromEntries(qs.docs.map((d) => [d.id, { s: d.data().status, at: d.data().issuedAt }]));
  await setDoc(doc(db, 'board', 'current'), { tickets, updatedAt: serverTimestamp() }); // まるごと上書き
}

export async function saveSettings(db, value) {
  await setDoc(doc(db, 'config', 'app'), value, { merge: true });
}

// その営業日の注文を全部読み、集計を数え直す（読み取りは注文の件数ぶんかかるので、ボタンを押したときだけ使う）
export async function recomputeFromOrders(db, day) {
  const qs = await getDocs(query(collection(db, 'orders'), where('businessDay', '==', day)));
  return recomputeDaily(qs.docs.map((d) => d.data()));
}
