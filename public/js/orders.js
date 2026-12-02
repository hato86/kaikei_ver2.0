// 会計と取消。注文・札・番号カウンタ・在庫・営業日集計を1つのトランザクションで更新する。
// 'firebase/firestore' はブラウザでは各 HTML の import map で CDN に、テストでは npm の firebase に解決される。

import { doc, collection, runTransaction, serverTimestamp, increment, deleteField } from 'firebase/firestore';
import { STOCK_ITEMS, DEFAULTS } from './menu.js';
import { buildOrderItems, orderTotal, orderUsage, checkPayment, allocateTicket, businessDay } from './logic.js';

export const STATUS_LABEL = { cooking: '調理中', ready: 'お渡しできます', served: '提供済', cancelled: '取消' };

// お客さん用の呼出の一覧（まとめ表 board/current）。札を書き換えるのと同じトランザクションで書き換え、
// 札とずれないようにする。merge なので、ほかの札の行には触らない。at は札の発行時刻（= 注文の createdAt）。
export function boardPut(tx, db, n, s, at) {
  tx.set(doc(db, 'board', 'current'), { tickets: { [n]: { s, at } }, updatedAt: serverTimestamp() }, { merge: true });
}
export function boardRemove(tx, db, n) {
  tx.set(doc(db, 'board', 'current'), { tickets: { [n]: deleteField() }, updatedAt: serverTimestamp() }, { merge: true });
}

// sign = -1 で在庫を減らす、+1 で戻す
function stockDelta(usage, sign) {
  return Object.fromEntries(Object.keys(STOCK_ITEMS).map((k) => [k, increment(sign * (usage[k] ?? 0))]));
}

function productDelta(items, sign) {
  return Object.fromEntries(items.map((it) => [it.productId, increment(sign * it.qty)]));
}

// 戻り値: { ticket, orderId, total, change, items }。お預かり不足・空き札なしは例外。
// orderId を渡すと、同じ orderId の会計は1回分しか記録しない（省略時は新しく作る）。
export async function checkout(db, cart, paid, { now = new Date(), ticketCount = DEFAULTS.ticketCount, orderId } = {}) {
  const items = buildOrderItems(cart);
  const payment = checkPayment(items, paid);
  if (!payment.ok) throw new Error(payment.error);
  const total = orderTotal(items);
  const usage = orderUsage(items);
  const day = businessDay(now);
  const orderRef = orderId ? doc(db, 'orders', orderId) : doc(collection(db, 'orders'));
  const counterRef = doc(db, 'counters', 'ticket');

  const ticket = await runTransaction(db, async (tx) => {
    // トランザクションは読み取りをすべて終えてから書き込む。
    // 通信が切れてコミットの返事だけが届かなかったとき、SDK はこの関数をやり直す。1回目がサーバーで
    // 成功していたら、売上・在庫を二重に数えず、札も別に割り当てず、そのときの札番号を返す。
    const done = await tx.get(orderRef);
    if (done.exists()) return done.data().ticket;
    const counter = await tx.get(counterRef);
    const n = await allocateTicket(counter.exists() ? counter.data().last : 0, ticketCount, async (k) => {
      const t = await tx.get(doc(db, 'tickets', String(k)));
      return !t.exists() || t.data().status === 'free';
    });
    if (n === null) throw new Error('空き札がありません。受け渡しが済んだ札を「提供済」にしてください');

    // 注文の createdAt と札の issuedAt は同じコミット時刻になる。取消・提供済の取り消しで
    // 「この札がまだこの注文のものか」を照合するのに使う。
    tx.set(orderRef, {
      ticket: n, items, total, paid, usage, status: 'cooking', businessDay: day, createdAt: serverTimestamp(),
    });
    tx.set(doc(db, 'tickets', String(n)), { status: 'cooking', issuedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    boardPut(tx, db, n, 'cooking', serverTimestamp());
    tx.set(counterRef, { last: n });
    tx.set(doc(db, 'stock', 'current'), stockDelta(usage, -1), { merge: true });
    tx.set(doc(db, 'daily', day), {
      revenue: increment(total), orders: increment(1), byProduct: productDelta(items, 1),
    }, { merge: true });
    return n;
  });
  return { ticket, orderId: orderRef.id, total, change: payment.change, items };
}

// 会計画面の「会計」ボタン。submit で会計し、reset でカートを空にしたことを知らせる。
// エラーのあとで同じカートのまま押し直したときは、1回目と同じ注文IDで送る。1回目がサーバーでは
// 成功していて返事だけが届かなかった場合も、checkout が同じIDの注文を見つけて二重に記録しない。
// カートが変わった・空にした・会計が済んだ、のどれかで、次は新しいIDにする。
// お預かりの額はIDの決め手にしない（押し直しの前に打ち直しても同じ会計として扱う）。
export function checkoutSession(db, checkoutFn = checkout) {
  let pending = null; // { key: カートの中身, orderId }
  return {
    async submit(cart, paid, opts = {}) {
      const key = JSON.stringify(Object.entries(cart).filter(([, qty]) => qty > 0).sort());
      if (pending?.key !== key) pending = { key, orderId: doc(collection(db, 'orders')).id };
      const r = await checkoutFn(db, cart, paid, { ...opts, orderId: pending.orderId });
      pending = null;
      return r;
    },
    reset() {
      pending = null;
    },
  };
}

// 注文の状態ごとの札の状態
const TICKET_STATUS = { cooking: 'cooking', ready: 'ready', served: 'free' };

// 注文を from → to に進め、札の状態を合わせる。
// 札が別の注文に渡っていたら（issuedAt が createdAt と違う）札には触らない。
// 提供済を戻すときは、札がまだ空いていてこの注文のものであることが条件（次の人に渡っていたら戻せない）。
async function moveOrder(db, orderId, from, to, fields) {
  const orderRef = doc(db, 'orders', orderId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists()) throw new Error('注文が見つかりません');
    const o = snap.data();
    // もう to になっている（別の端末が先に押した、通信のやり直しで2回目が来た）なら何もしない
    if (o.status === to) return;
    if (o.status !== from) {
      throw new Error(`札 ${o.ticket} 番は「${STATUS_LABEL[o.status] ?? o.status}」なので「${STATUS_LABEL[to]}」にできません`);
    }
    const ticketRef = doc(db, 'tickets', String(o.ticket));
    const t = await tx.get(ticketRef);
    const ownsTicket = t.exists() && t.data().issuedAt?.isEqual(o.createdAt);
    if (from === 'served' && !(ownsTicket && t.data().status === 'free')) {
      throw new Error(`札 ${o.ticket} 番はもう次の注文に使われているので戻せません`);
    }
    tx.update(orderRef, { status: to, ...fields });
    if (ownsTicket) {
      tx.update(ticketRef, { status: TICKET_STATUS[to], updatedAt: serverTimestamp() });
      if (to === 'served') boardRemove(tx, db, o.ticket);
      else boardPut(tx, db, o.ticket, to, o.createdAt);
    }
  });
}

export const markReady = (db, orderId) => moveOrder(db, orderId, 'cooking', 'ready', { readyAt: serverTimestamp() });
export const undoReady = (db, orderId) => moveOrder(db, orderId, 'ready', 'cooking', { readyAt: null });
export const markServed = (db, orderId) => moveOrder(db, orderId, 'ready', 'served', { servedAt: serverTimestamp() });
export const undoServed = (db, orderId) => moveOrder(db, orderId, 'served', 'ready', { servedAt: null });

// 調理中・お渡しできます の注文だけ取消できる。在庫と売上は注文した営業日の分を戻す。
export async function cancelOrder(db, orderId) {
  const orderRef = doc(db, 'orders', orderId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists()) throw new Error('注文が見つかりません');
    const o = snap.data();
    if (o.status === 'cancelled') return; // 取消済み（二重に押した・通信のやり直し）。在庫と売上を二重に戻さない
    if (o.status !== 'cooking' && o.status !== 'ready') {
      throw new Error(`この注文は取消できません（${STATUS_LABEL[o.status] ?? o.status}）`);
    }
    const ticketRef = doc(db, 'tickets', String(o.ticket));
    const t = await tx.get(ticketRef);

    tx.update(orderRef, { status: 'cancelled', cancelledAt: serverTimestamp() });
    // 札が別の注文に渡っていたら（強制解放→再割り当て）、その札には触らない
    if (t.exists() && t.data().issuedAt?.isEqual(o.createdAt)) {
      tx.update(ticketRef, { status: 'free', updatedAt: serverTimestamp() });
      boardRemove(tx, db, o.ticket);
    }
    tx.set(doc(db, 'stock', 'current'), stockDelta(o.usage, 1), { merge: true });
    tx.set(doc(db, 'daily', o.businessDay), {
      revenue: increment(-o.total), cancelled: increment(1), byProduct: productDelta(o.items, -1),
    }, { merge: true });
  });
}
