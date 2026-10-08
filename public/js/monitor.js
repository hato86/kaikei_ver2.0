// 店頭の呼び出しモニター（TV）。tickets だけを読む（ログイン不要）。
// 新しく「お渡しできます」になった番号は、しばらく目立たせる。

import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { db } from './firebase-core.js';
import { boardColumns } from './logic.js';
import { h } from './dom.js';
import { callUrl, qrSvg } from './qr.js';

const $ = (id) => document.getElementById(id);
const NEW_MS = 15000; // お渡しできます になってから、この間は目立たせる

let columns = { cooking: [], ready: [] };
const readySince = new Map(); // 札番号 → この画面で最初に「お渡しできます」を見た時刻
let firstSnapshot = true;

const q = query(collection(db, 'tickets'), where('status', 'in', ['cooking', 'ready']));
onSnapshot(q, { includeMetadataChanges: true }, (qs) => {
  const tickets = qs.docs.map((d) => ({
    n: Number(d.id),
    status: d.data().status,
    issuedAt: d.data().issuedAt?.toMillis() ?? Infinity,
  }));
  columns = boardColumns(tickets);
  const now = Date.now();
  for (const n of [...readySince.keys()]) if (!columns.ready.includes(n)) readySince.delete(n);
  // 開いた時点ですでに呼び出し中の番号は「新しい」扱いにしない
  for (const n of columns.ready) if (!readySince.has(n)) readySince.set(n, firstSnapshot ? 0 : now);
  firstSnapshot = false;
  $('monitor-net').textContent = qs.metadata.fromCache ? '通信が切れています。表示が古い可能性があります' : '';
  render();
}, () => {
  $('monitor-net').textContent = '通信できません。表示が古い可能性があります';
});

// 番号が多くて列に収まらないときは、収まるまで文字を小さくする（画面に出ない番号を作らない）
function fitColumn(list) {
  const col = list.closest('.col');
  const limit = () => col.getBoundingClientRect().bottom - parseFloat(getComputedStyle(col).paddingBottom);
  for (let fit = 1; fit >= 0.3; fit = Math.round((fit - 0.1) * 10) / 10) {
    col.style.setProperty('--fit', fit);
    const last = list.lastElementChild;
    if (!last || last.getBoundingClientRect().bottom <= limit()) return;
  }
}

function render() {
  const now = Date.now();
  const nums = (list, isNew = () => false) => (list.length === 0
    ? [h('li', { class: 'empty-col' }, 'なし')]
    : list.map((n) => h('li', { class: isNew(n) ? 'num is-new' : 'num' }, n)));
  $('col-cooking').replaceChildren(...nums(columns.cooking));
  $('col-ready').replaceChildren(...nums(columns.ready, (n) => now - (readySince.get(n) ?? 0) < NEW_MS));
  fitColumn($('col-cooking'));
  fitColumn($('col-ready'));
}

// 読み逃した人向けの共通 QR（番号は読み取ったあとで入力してもらう）
$('monitor-qr').replaceChildren(qrSvg(callUrl(location.origin), 'お呼び出しページのQRコード'));

setInterval(render, 1000); // 「新しい」表示を時間で外す
