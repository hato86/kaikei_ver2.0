// お客さんの呼出画面（QR から開く）。店頭モニターと同じ番号の一覧を、30秒ごとに読み直す。
// 入力欄は無い。一覧の自分の番号をタップすると、その番号が呼ばれたときに音・振動・点滅で知らせる。
// タップした番号はこのスマホの中（sessionStorage）だけに覚え、サーバーには何も送らない。
// 読むのはまとめ表（board/current）1件だけ。画面が裏にある間は読まない（無料枠の読み取り回数を抑えるため）。

import { doc, getDoc } from 'firebase/firestore';
import { db } from './firebase-core.js';
import { boardLists, watchState } from './logic.js';
import { enableAlerts, chime, vibrate } from './alert.js';
import { h } from './dom.js';

const $ = (id) => document.getElementById(id);
const POLL_MS = 30000;
const REPEAT_MS = 15000; // お渡しできます の間、この間隔で知らせ直す
const WATCH_KEY = 'kaikei-watch';

let entries = {}; // まとめ表の中身 { "12": { s, at(ミリ秒) } }
let loaded = false;
let watch = loadWatch(); // { n, at } | null
let lastState = null;
let pollTimer = null;
let repeatTimer = null;
let titleTimer = null;
let message = ''; // 受け取り済みなどの一言

function loadWatch() {
  try {
    return JSON.parse(sessionStorage.getItem(WATCH_KEY));
  } catch {
    return null;
  }
}
function saveWatch(value) {
  watch = value;
  try {
    if (value) sessionStorage.setItem(WATCH_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(WATCH_KEY);
  } catch { /* 保存できなくても、開いている間は動く */ }
}

// ---------- 読み込み ----------

async function refresh() {
  try {
    const s = await getDoc(doc(db, 'board', 'current'));
    const raw = s.exists() ? (s.data().tickets ?? {}) : {};
    entries = Object.fromEntries(Object.entries(raw).map(([n, v]) => [n, { s: v.s, at: v.at?.toMillis() ?? null }]));
    loaded = true;
    const time = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    $('updated').textContent = `${time} 時点（30秒ごとに自動で更新）`;
  } catch {
    $('updated').textContent = '通信できません。店頭の呼び出しモニターでご確認ください';
  }
  render();
}

function schedule() {
  clearTimeout(pollTimer);
  if (document.visibilityState !== 'visible') return;
  pollTimer = setTimeout(async () => {
    await refresh();
    schedule();
  }, POLL_MS);
}

// 画面に戻ってきたらすぐ読み直す。裏にある間は読まない
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refresh().then(schedule);
  else clearTimeout(pollTimer);
});

// ---------- 自分の番号のお知らせ ----------

function toggleWatch(n) {
  message = '';
  if (watch?.n === n) {
    saveWatch(null);
  } else {
    saveWatch({ n, at: entries[String(n)]?.at ?? null });
    enableAlerts(); // タップした操作の中で音を鳴らせる状態にする（ブラウザの決まり）
  }
  render();
}

function startReadyAlert() {
  const ring = () => { chime(3); vibrate(); };
  ring();
  repeatTimer = setInterval(ring, REPEAT_MS);
  let on = false;
  titleTimer = setInterval(() => {
    on = !on;
    document.title = on ? `【お渡しできます】${watch?.n}番` : `🔔 ${watch?.n}番 お渡しできます`;
  }, 1000);
}

function stopReadyAlert() {
  clearInterval(repeatTimer);
  clearInterval(titleTimer);
  repeatTimer = null;
  titleTimer = null;
  document.title = 'お呼び出し';
}

// ---------- 表示 ----------

function renderWatchPanel(state) {
  const panel = $('watch-panel');
  if (!watch) {
    // replaceChildren は null を「null」という文字で入れてしまうので、無いものは除く
    panel.replaceChildren(...[
      message && h('p', { class: 'watch-message' }, message),
      h('p', { class: 'watch-hint' }, '自分の番号をタップすると、できあがったときに音と画面の点灯でお知らせします。'),
    ].filter(Boolean));
    return;
  }
  const text = state === 'ready' ? `${watch.n}番、お渡しできます` : `${watch.n}番をお知らせします（今は調理中です）`;
  panel.replaceChildren(
    h('p', { class: 'watch-status' }, text),
    h('button', { type: 'button', class: 'watch-stop', onclick: () => toggleWatch(watch.n) }, 'お知らせをやめる'),
  );
}

function numberButton(n, kind) {
  const watched = watch?.n === n;
  return h('li', {}, h('button', {
    type: 'button',
    class: watched ? 'board-num is-watched' : 'board-num',
    'aria-pressed': watched ? 'true' : 'false',
    'aria-label': `${n}番（${kind === 'ready' ? 'お渡しできます' : '調理中'}）${watched ? '・お知らせ中' : ''}`,
    'data-n': n,
    onclick: () => toggleWatch(n),
  }, n));
}

function render() {
  let state = null;
  if (watch && loaded) {
    state = watchState(entries, watch);
    if (state === 'gone') {
      // 一覧から消えた（受け渡し済み）か、同じ番号が次の人の札になった
      message = `${watch.n}番は一覧から消えました。お受け取りありがとうございました。`;
      saveWatch(null);
      state = null;
    }
  }
  if (state === 'ready' && lastState !== 'ready') startReadyAlert();
  if (state !== 'ready') stopReadyAlert();
  lastState = state;
  document.body.dataset.view = state === 'ready' ? 'ready' : 'board';

  renderWatchPanel(state);
  const lists = boardLists(entries);
  const empty = (text) => [h('li', { class: 'board-empty' }, loaded ? text : '読み込み中…')];
  $('ready-list').replaceChildren(...(lists.ready.length ? lists.ready.map((n) => numberButton(n, 'ready')) : empty('なし')));
  $('cooking-list').replaceChildren(...(lists.cooking.length ? lists.cooking.map((n) => numberButton(n, 'cooking')) : empty('なし')));
}

render();
refresh().then(schedule);
