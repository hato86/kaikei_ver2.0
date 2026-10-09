// お客さんの呼出画面（QR から開く）。店頭モニターと同じ番号の一覧を、リアルタイムで受け取る。
// 入力欄は無い。一覧の自分の番号をタップすると、その番号が呼ばれたときに音・振動・点滅で知らせる。
// タップした番号はこのスマホの中（sessionStorage）だけに覚え、サーバーには何も送らない。
//
// 読み取り回数を抑えるため（Firestore はまとめ表が変わるたびに、見ている人数ぶん数える）:
// - 読むのはまとめ表（board/current）1件だけ
// - 画面が裏に回ったら接続を切り、表に戻ったらつなぎ直す
// - 開きっぱなしにしないよう、決まった時間で更新を止める（logic.js の liveDeadline）
//   番号をタップしていなければ10分、タップしていれば番号が一覧から消えたとき（最長60分）

import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase-core.js';
import { boardLists, watchState, liveDeadline } from './logic.js';
import { enableAlerts, releaseScreen, chime, vibrate } from './alert.js';
import { h } from './dom.js';

const $ = (id) => document.getElementById(id);
const REPEAT_MS = 15000; // お渡しできます の間、この間隔で知らせ直す
const WATCH_KEY = 'kaikei-watch';

let entries = {}; // まとめ表の中身 { "12": { s, at(ミリ秒) } }
let loaded = false;
let watch = loadWatch(); // { n, at, since } | null（since = タップした時刻）
let lastState = null;
let message = ''; // 受け取り済みなどの一言

let live = false; // 更新を受け取る時間の中か（裏に回っても live のまま。表に戻ったらつなぎ直す）
let liveSince = 0;
let unsubscribe = null;
let deadlineTimer = null;
let repeatTimer = null;
let titleTimer = null;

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

// ---------- 接続と、更新を止める期限 ----------

const deadline = () => liveDeadline({ liveSince, watchSince: watch?.since ?? null });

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

function armDeadline() {
  clearTimeout(deadlineTimer);
  const ms = deadline() - Date.now();
  if (ms <= 0) stopLive();
  else deadlineTimer = setTimeout(stopLive, ms);
}

function startLive() {
  live = true;
  liveSince = Date.now();
  connect();
  armDeadline();
  render();
}

function stopLive() {
  live = false;
  disconnect();
  clearTimeout(deadlineTimer);
  stopReadyAlert();
  releaseScreen();
  render();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') {
    disconnect(); // 裏にある間は受け取らない（読み取りに数えられないように）
    return;
  }
  if (live && Date.now() >= deadline()) stopLive();
  else connect();
});

// ---------- 自分の番号のお知らせ ----------

function toggleWatch(n) {
  message = '';
  if (watch?.n === n) {
    saveWatch(null);
    liveSince = Date.now(); // タップをやめたら、そこから10分は更新を続ける
    releaseScreen();
  } else {
    saveWatch({ n, at: entries[String(n)]?.at ?? null, since: Date.now() });
    enableAlerts(); // タップした操作の中で音を鳴らせる状態にする（ブラウザの決まり）
  }
  armDeadline();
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
    // 止まっている間は古い一覧なので、タップで登録させない（「最新の状況を見る」で再開してから）
    disabled: !live,
    onclick: () => toggleWatch(n),
  }, n));
}

function render() {
  let state = null;
  if (watch && loaded && live) {
    state = watchState(entries, watch);
    if (state === 'gone') {
      // 一覧から消えた（受け渡し済み）か、同じ番号が次の人の札になった → お知らせを終えて更新も止める
      message = `${watch.n}番は一覧から消えました。お受け取りありがとうございました。`;
      saveWatch(null);
      stopLive();
      return;
    }
  }
  if (state === 'ready' && lastState !== 'ready') startReadyAlert();
  if (state !== 'ready') stopReadyAlert();
  lastState = state;
  document.body.dataset.view = state === 'ready' ? 'ready' : 'board';
  document.body.classList.toggle('is-paused', !live);

  renderStatusLine();
  renderWatchPanel(state);
  const lists = boardLists(entries);
  const empty = (text) => [h('li', { class: 'board-empty' }, loaded ? text : '読み込み中…')];
  $('ready-list').replaceChildren(...(lists.ready.length ? lists.ready.map((n) => numberButton(n, 'ready')) : empty('なし')));
  $('cooking-list').replaceChildren(...(lists.cooking.length ? lists.cooking.map((n) => numberButton(n, 'cooking')) : empty('なし')));
}

startLive();
