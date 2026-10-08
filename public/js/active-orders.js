// 進行中（調理中・お渡しできます）の注文の購読。会計・調理・受け渡しの3画面で共通。

import { collection, query, where, onSnapshot } from 'firebase/firestore';

// Timestamp を並べ替え用のミリ秒に。書き込み直後でまだサーバー時刻が無いものは最後に回す。
export const millisOf = (ts) => ts?.toMillis() ?? Infinity;

// onOrders には createdAt の古い順に並べた配列を渡す。
// 件数は最大でも札の枚数なので、並べ替えは手元で行う（複合インデックスを作らないため）。
// onServer には「サーバーから最新を受け取れているか」を渡す（接続表示用）。
export function watchActiveOrders(db, onOrders, onError, onServer = () => {}) {
  const q = query(collection(db, 'orders'), where('status', 'in', ['cooking', 'ready']));
  return onSnapshot(q, { includeMetadataChanges: true }, (qs) => {
    onServer(!qs.metadata.fromCache);
    onOrders(qs.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => millisOf(a.createdAt) - millisOf(b.createdAt)));
  }, onError);
}
