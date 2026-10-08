// 店員画面（会計・調理・受け渡し）共通のログインと接続表示。
// #login-view にログインフォームを描き、ログイン中だけ [data-auth="in"] の要素を表示する。

import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth, IS_EMULATOR } from './firebase.js';
import { h } from './dom.js';

function loginErrorText(code) {
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'メールアドレスかパスワードが違います。Firebase コンソールの Authentication に登録したものと同じか確認してください';
    case 'auth/invalid-email':
      return 'メールアドレスの形が正しくありません';
    case 'auth/too-many-requests':
      return '失敗が続いたため、しばらくログインできません。数分待ってから試してください';
    case 'auth/network-request-failed':
      return '通信できません。ネットワークを確認してください';
    case 'auth/operation-not-allowed':
      return 'メール/パスワードでのログインが有効になっていません（Firebase コンソールの Authentication の設定）';
    default:
      return 'ログインできませんでした';
  }
}

// 上部バーの画面切り替え。呼出モニター（TV 専用・ログイン不要）は入れない
const STAFF_PAGES = [
  ['register.html', '会計'],
  ['kitchen.html', '調理'],
  ['handover.html', '受け渡し'],
  ['admin.html', '管理'],
];

// leaveGuard: 画面を離れる前に呼ばれる。確認文を返したら確認ダイアログを出し、キャンセルなら移動しない
function staffNav(leaveGuard) {
  const here = location.pathname.split('/').pop();
  return h('nav', { class: 'staff-nav', 'aria-label': '店員画面の切り替え', 'data-auth': 'in', hidden: true },
    STAFF_PAGES.map(([href, label]) => h('a', {
      href,
      class: href === here ? 'current' : null,
      'aria-current': href === here ? 'page' : null,
      onclick: (e) => {
        const message = leaveGuard();
        if (message && !confirm(message)) e.preventDefault();
      },
    }, label)));
}

export function setupStaffLogin(onUserChange, { leaveGuard = () => null } = {}) {
  document.querySelector('.bar h1').after(staffNav(leaveGuard));
  const view = document.getElementById('login-view');
  const email = h('input', { id: 'login-email', type: 'email', autocomplete: 'username', required: true });
  const password = h('input', { id: 'login-password', type: 'password', autocomplete: 'current-password', required: true });
  const error = h('p', { id: 'login-error', class: 'error', role: 'alert' });

  view.replaceChildren(h('form', {
    id: 'login-form',
    class: 'card login',
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      try {
        await signInWithEmailAndPassword(auth, email.value.trim(), password.value);
        password.value = '';
      } catch (err) {
        // 原因を切り分けられるよう、エラーコードも出す
        error.textContent = `${loginErrorText(err.code)}（${err.code ?? err.message}）`;
      }
    },
  },
  h('h2', {}, '店員ログイン'),
  h('p', {}, 'この端末で最初の1回だけ必要です。'),
  IS_EMULATOR && h('p', { id: 'emu-hint', class: 'emu-hint' },
    'ここは練習用（エミュレータ）の画面です。本番の店員アカウントではログインできません。練習用のアカウントは ',
    h('code', {}, 'tools/emu-dev.js'), ' に書いてあります。'),
  h('label', {}, 'メールアドレス', email),
  h('label', {}, 'パスワード', password),
  h('button', { type: 'submit', class: 'btn-primary' }, 'ログイン'),
  error));

  document.getElementById('env-badge').hidden = !IS_EMULATOR;
  document.getElementById('logout').addEventListener('click', () => {
    if (confirm('ログアウトしますか？この端末でもう一度ログインが必要になります')) signOut(auth);
  });

  onAuthStateChanged(auth, (user) => {
    view.hidden = !!user;
    for (const el of document.querySelectorAll('[data-auth="in"]')) el.hidden = !user;
    onUserChange(user);
  });
}

// 接続表示。ブラウザがオンラインで、かつ Firestore サーバーから最新を受け取れているときだけ「オンライン」。
// setServer() には onSnapshot の !metadata.fromCache を渡す。
// 最初の表示では onChange を呼ばない（呼び出し側がまだ戻り値を受け取っていないため）。
export function connectionPill(el, offlineText, onChange = () => {}) {
  const net = { browser: navigator.onLine, server: false };
  const isOnline = () => net.browser && net.server;
  const render = (notify = true) => {
    el.textContent = isOnline() ? 'オンライン' : offlineText;
    el.className = isOnline() ? 'pill net-ok' : 'pill net-ng';
    if (notify) onChange(isOnline());
  };
  window.addEventListener('online', () => { net.browser = true; render(); });
  window.addEventListener('offline', () => { net.browser = false; render(); });
  render(false);
  return { setServer(v) { net.server = v; render(); }, isOnline };
}
