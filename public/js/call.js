// お客さんページ（番号札のQRから開く）。自分の札1枚（tickets/{n}）だけを監視し、
// お渡しできるようになったら、音・光・振動・読み上げで知らせる。ログインは不要。

import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase-core.js';
import { parseTicketParam, callView } from './logic.js';
import { enableAlerts, alertsEnabled, chime, vibrate } from './alert.js';

const $ = (id) => document.getElementById(id);
const REPEAT_MS = 15000; // お渡しできます の間、この間隔で知らせ直す

const TEXT = {
  loading: ['確認しています…', ''],
  idle: ['この番号札は現在使われていません', 'お会計前か、すでにお受け取り済みです。番号をお確かめください。'],
  cooking: ['調理中です', 'できあがったら、この画面でお知らせします。画面を開いたままお待ちください。'],
  ready: ['お渡しできます', '番号札を受け渡し口へお持ちください。'],
  done: ['お受け取りありがとうございました', 'またのご利用をお待ちしています。'],
  error: ['通信できません', '店頭の呼び出しモニターでご確認ください。'],
};

let n = null;
let view = 'loading';
let unsubscribe = null;
let repeatTimer = null;
let titleTimer = null;

// このページで最初に見た札の発行時刻。札が次の人に渡ったことを見分けるのに使う。
// タブを閉じるまで残す（再読み込みしても、前の人の画面に次の人の状況が出ないように）。
const seenKey = (num) => `kaikei-call-${num}`;
function loadSeen(num) {
  try {
    const v = sessionStorage.getItem(seenKey(num));
    return v == null ? null : Number(v);
  } catch {
    return null;
  }
}
function saveSeen(num, value) {
  try {
    if (value == null) sessionStorage.removeItem(seenKey(num));
    else sessionStorage.setItem(seenKey(num), String(value));
  } catch { /* 保存できなくても表示はできる */ }
}

function stopWatching() {
  unsubscribe?.();
  unsubscribe = null;
}

function watch(num) {
  stopWatching();
  n = num;
  $('ask-number').hidden = true;
  $('ticket-view').hidden = false;
  $('call-number').textContent = n;
  show('loading');
  unsubscribe = onSnapshot(doc(db, 'tickets', String(n)), (s) => {
    const data = s.exists() ? s.data() : null;
    const ticket = data && { status: data.status, issuedAt: data.issuedAt?.toMillis() ?? null };
    const result = callView(ticket, loadSeen(n));
    saveSeen(n, result.seen);
    show(result.view);
    if (result.view === 'done') stopWatching(); // ここから先、この札が誰に渡っても画面は変わらない
  }, () => show('error'));
}

function show(next) {
  const prev = view;
  view = next;
  document.body.dataset.view = next;
  document.title = n ? `${n}番 ${TEXT[next][0]}` : 'お呼び出し';
  $('call-status').textContent = TEXT[next][0];
  $('call-detail').textContent = TEXT[next][1];
  const waiting = next === 'cooking' || next === 'ready';
  $('enable-alerts').hidden = !waiting || alertsEnabled();
  $('alerts-on').hidden = !waiting || !alertsEnabled();
  $('recheck').hidden = next !== 'done';
  if (next === 'ready' && prev !== 'ready') startReadyAlert();
  if (next !== 'ready') stopReadyAlert();
}

function startReadyAlert() {
  const ring = () => { chime(3); vibrate(); };
  ring();
  repeatTimer = setInterval(ring, REPEAT_MS);
  // タブの見出しも点滅させる（別のタブを見ていても気づけるように）
  let on = false;
  titleTimer = setInterval(() => {
    on = !on;
    document.title = on ? `【お渡しできます】${n}番` : `🔔 ${n}番 お渡しできます`;
  }, 1000);
}

function stopReadyAlert() {
  clearInterval(repeatTimer);
  clearInterval(titleTimer);
  repeatTimer = null;
  titleTimer = null;
}

function askNumber(message = '') {
  stopWatching();
  stopReadyAlert();
  $('ticket-view').hidden = true;
  $('ask-number').hidden = false;
  $('ask-error').textContent = message;
  document.body.dataset.view = 'ask';
  $('number-input').focus();
}

$('ask-number').addEventListener('submit', (e) => {
  e.preventDefault();
  const num = parseTicketParam($('number-input').value.trim());
  if (num == null) {
    $('ask-error').textContent = '1〜999 の番号を入力してください';
    return;
  }
  history.replaceState(null, '', `?n=${num}`);
  watch(num);
});

$('change-number').addEventListener('click', () => askNumber());

$('recheck').addEventListener('click', () => {
  saveSeen(n, null);
  watch(n);
});

$('enable-alerts').addEventListener('click', async () => {
  await enableAlerts();
  show(view);
});

const param = new URLSearchParams(location.search).get('n');
const initial = parseTicketParam(param);
if (initial != null) watch(initial);
else askNumber(param == null ? '' : 'QRコードの番号を読み取れませんでした。番号を入力してください。');
