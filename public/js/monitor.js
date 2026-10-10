// 店頭の呼び出しモニター（TV）。tickets だけを読む（ログイン不要）。
// 新しく「お渡しできます」になった番号は、しばらく目立たせる。

import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { db } from './firebase-core.js';
import { boardColumns, scrollStep } from './logic.js';
import { h } from './dom.js';
import { callUrl, qrSvg } from './qr.js';
import { STAFF_PAGES } from './staff-pages.js';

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

// ---------- 番号の大きさと自動スクロール ----------
// 番号の文字は、列に収まる一番大きいサイズにする（少ないときは画面いっぱいに大きく、多いときは小さく）。
// 下限まで小さくしても入りきらないときは、その列だけ自動でスクロールする（調理中とお渡しできますは別々に動く）。
// 大きさは画面の高さに対する割合（vh）。番号か列の大きさが変わったときだけ計算し直す。
const SIZE_VH = { 'col-ready': { max: 40, min: 10 }, 'col-cooking': { max: 25, min: 6 } };
const PAUSE_MS = 3000; // スクロールの一番上と一番下で止まる時間
const SPEED_VH = 4; // 下へ進む速さ（1秒に画面の高さの4%）。上へ戻るときはこの4倍
const fittedFor = {}; // 列ごとに、最後に大きさを決めたときの「番号と列の大きさ」
const scrollState = new Map(); // 列 → { phase: top | down | bottom | up, pos, since }

const overflows = (list) => list.scrollHeight > list.clientHeight + 1 || list.scrollWidth > list.clientWidth + 1;
const setSize = (list, px) => list.style.setProperty('--size', `${px}px`);

function fillColumn(list) {
  const key = `${[...list.children].map((li) => li.textContent).join(',')}|${list.clientWidth}x${list.clientHeight}`;
  if (fittedFor[list.id] === key) return;
  fittedFor[list.id] = key;
  const vh = innerHeight / 100;
  let lo = SIZE_VH[list.id].min * vh;
  let hi = SIZE_VH[list.id].max * vh;
  setSize(list, hi);
  if (!overflows(list)) return;
  setSize(list, lo);
  if (overflows(list)) return; // 下限でも入りきらない → この大きさのまま自動スクロール
  // 収まる一番大きいサイズを二分探索で探す
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    setSize(list, mid);
    if (overflows(list)) hi = mid;
    else lo = mid;
  }
  setSize(list, lo);
}

// 上で止まる → ゆっくり下へ → 下で止まる → 上へ戻る、をくり返す（logic.js の scrollStep）。入りきっている列は一番上のまま
function stepScroll(list, now, dt) {
  const st = scrollStep(scrollState.get(list), {
    max: list.scrollHeight - list.clientHeight, now, dt, speed: (SPEED_VH * innerHeight) / 100, pauseMs: PAUSE_MS,
  });
  list.scrollTop = st.pos;
  scrollState.set(list, st);
}

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(now - lastFrame, 100); // 裏に回って止まっていた間の分は進めない
  lastFrame = now;
  stepScroll($('col-cooking'), now, dt);
  stepScroll($('col-ready'), now, dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

let drawn = ''; // 最後に描いた番号と「新しい」印
function render() {
  const now = Date.now();
  const isNew = (n) => now - (readySince.get(n) ?? 0) < NEW_MS;
  const key = `${columns.cooking.join(',')}|${columns.ready.map((n) => (isNew(n) ? `${n}*` : n)).join(',')}`;
  if (key === drawn) { // 中身が同じなら作り直さない（画面の大きさが変わったときの合わせ直しだけ）
    fillColumn($('col-cooking'));
    fillColumn($('col-ready'));
    return;
  }
  drawn = key;
  const nums = (list, isNew = () => false) => (list.length === 0
    ? [h('li', { class: 'empty-col' }, 'なし')]
    : list.map((n) => h('li', { class: isNew(n) ? 'num is-new' : 'num' }, n)));
  $('col-cooking').replaceChildren(...nums(columns.cooking));
  $('col-ready').replaceChildren(...nums(columns.ready, isNew));
  fillColumn($('col-cooking'));
  fillColumn($('col-ready'));
}

// スマホでも呼び出し状況を見られる QR
$('monitor-qr').replaceChildren(qrSvg(callUrl(location.origin), 'お呼び出しページのQRコード'));

// 店員用のタブ（会計・調理などへ移る）。全画面の間は隠す
$('monitor-nav').replaceChildren(...STAFF_PAGES.map(([href, label]) => h('a', {
  href,
  class: href === 'monitor.html' ? 'current' : null,
  'aria-current': href === 'monitor.html' ? 'page' : null,
}, label)));

// 全画面表示（ブラウザの枠やアドレス欄を消す）。ボタンでも F11 キーでもよい。戻すのは Esc か F11
$('fullscreen').addEventListener('click', () => document.documentElement.requestFullscreen?.());
function updateFull() {
  // F11 の全画面は fullscreenElement に出ないので、窓が画面と同じ大きさかでも判定する
  const full = !!document.fullscreenElement || (innerWidth >= screen.width - 1 && innerHeight >= screen.height - 1);
  document.body.classList.toggle('is-full', full);
}
// 全画面にした・窓の大きさを変えたときに、番号の大きさを決め直す
document.addEventListener('fullscreenchange', () => { updateFull(); render(); });
window.addEventListener('resize', () => { updateFull(); render(); });
updateFull();
setInterval(render, 1000); // 「新しい」表示を時間で外す
