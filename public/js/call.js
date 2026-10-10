// お客さんの呼出画面（QR から開く）。店頭モニターと同じ番号の一覧を、リアルタイムで見るだけの画面。
// 入力も、番号を選ぶ操作も無い（いたずら対策）。
//
// 読み取り回数を抑えるため（Firestore はまとめ表が変わるたびに、見ている人数ぶん数える）:
// - 読むのはまとめ表（board/current）1件だけ
// - 画面が裏に回ったら接続を切り、表に戻ったらすぐつなぎ直す（表に出ている間はずっとリアルタイム）

import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase-core.js';
import { boardLists } from './logic.js';
import { h } from './dom.js';

const $ = (id) => document.getElementById(id);

let entries = {}; // まとめ表の中身 { "12": { s, at(ミリ秒) } }
let loaded = false;
let stale = false; // 通信が切れていて、表示が古いかもしれない
let unsubscribe = null;

// ---------- 接続 ----------

function connect() {
  if (unsubscribe || document.visibilityState !== 'visible') return;
  // 通信が切れてもエラーにはならず、手元に残っている古い一覧（fromCache）が届くので、それを見分ける
  unsubscribe = onSnapshot(doc(db, 'board', 'current'), { includeMetadataChanges: true }, (s) => {
    const raw = s.exists() ? (s.data().tickets ?? {}) : {};
    entries = Object.fromEntries(Object.entries(raw).map(([n, v]) => [n, { s: v.s, at: v.at?.toMillis() ?? null }]));
    loaded = true;
    stale = s.metadata.fromCache;
    render();
  }, () => {
    unsubscribe = null; // 表に戻ったときにつなぎ直せるように
    $('updated').textContent = '通信できません。店頭の呼び出しモニターでご確認ください';
  });
}

function disconnect() {
  unsubscribe?.();
  unsubscribe = null;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') connect();
  else disconnect(); // 裏にある間は受け取らない（読み取りに数えられないように）
});

// ---------- 表示 ----------

function render() {
  const time = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('updated').textContent = !loaded ? '接続しています…'
    : stale ? '通信がつながっていません。表示が古い可能性があります（店頭のモニターでもご確認ください）'
      : `リアルタイムで更新中（${time} 時点）`;
  document.body.classList.toggle('is-stale', loaded && stale);
  const lists = boardLists(entries);
  const nums = (list) => (list.length
    ? list.map((n) => h('li', { class: 'board-num' }, n))
    : [h('li', { class: 'board-empty' }, loaded ? 'なし' : '読み込み中…')]);
  $('cooking-list').replaceChildren(...nums(lists.cooking));
  $('ready-list').replaceChildren(...nums(lists.ready));
}

render();
connect();
