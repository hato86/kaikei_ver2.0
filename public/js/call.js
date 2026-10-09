// お客さんの呼出画面（QR から開く）。店頭モニターと同じ番号の一覧を、リアルタイムで見るだけの画面。
// 入力も、番号を選ぶ操作も無い（いたずら対策）。
//
// 読み取り回数を抑えるため（Firestore はまとめ表が変わるたびに、見ている人数ぶん数える）:
// - 読むのはまとめ表（board/current）1件だけ
// - 画面が裏に回ったら接続を切り、表に戻ったらつなぎ直す
// - 開きっぱなしにしないよう、開いてから10分で更新を止める（「最新の状況を見る」で再開。logic.js の liveDeadline）

import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase-core.js';
import { boardLists, liveDeadline } from './logic.js';
import { h } from './dom.js';

const $ = (id) => document.getElementById(id);

let entries = {}; // まとめ表の中身 { "12": { s, at(ミリ秒) } }
let loaded = false;
let live = false; // 更新を受け取る時間の中か（裏に回っても live のまま。表に戻ったらつなぎ直す）
let liveSince = 0;
let unsubscribe = null;
let deadlineTimer = null;

// ---------- 接続と、更新を止める期限 ----------

function connect() {
  if (unsubscribe || !live || document.visibilityState !== 'visible') return;
  unsubscribe = onSnapshot(doc(db, 'board', 'current'), (s) => {
    const raw = s.exists() ? (s.data().tickets ?? {}) : {};
    entries = Object.fromEntries(Object.entries(raw).map(([n, v]) => [n, { s: v.s, at: v.at?.toMillis() ?? null }]));
    loaded = true;
    render();
  }, () => {
    $('updated').textContent = '通信できません。店頭の呼び出しモニターでご確認ください';
  });
}

function disconnect() {
  unsubscribe?.();
  unsubscribe = null;
}

function startLive() {
  live = true;
  liveSince = Date.now();
  connect();
  clearTimeout(deadlineTimer);
  deadlineTimer = setTimeout(stopLive, liveDeadline(liveSince) - Date.now());
  render();
}

function stopLive() {
  live = false;
  disconnect();
  clearTimeout(deadlineTimer);
  render();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') {
    disconnect(); // 裏にある間は受け取らない（読み取りに数えられないように）
    return;
  }
  if (live && Date.now() >= liveDeadline(liveSince)) stopLive();
  else connect();
});

// ---------- 表示 ----------

function renderStatusLine() {
  const time = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (live) {
    $('updated').replaceChildren(`リアルタイムで更新中（${time} 時点）`);
    return;
  }
  $('updated').replaceChildren(
    '通信と電池の節約のため、更新を止めています。',
    h('button', { type: 'button', class: 'resume-btn', onclick: startLive }, '最新の状況を見る'),
  );
}

function render() {
  document.body.classList.toggle('is-paused', !live);
  renderStatusLine();
  const lists = boardLists(entries);
  const nums = (list) => (list.length
    ? list.map((n) => h('li', { class: 'board-num' }, n))
    : [h('li', { class: 'board-empty' }, loaded ? 'なし' : '読み込み中…')]);
  $('cooking-list').replaceChildren(...nums(lists.cooking));
  $('ready-list').replaceChildren(...nums(lists.ready));
}

startLive();
