// Firebase の接続設定（kaikei-2026）。ブラウザに配布される前提の値で、秘密情報ではない。
// アクセス制御は firestore.rules で行う。Analytics は使わないので measurementId は載せていない。

export const firebaseConfig = {
  apiKey: 'AIzaSyDftHimREI42Uz2e5EBgzZ81A2Yh4PKRaA',
  authDomain: 'kaikei-2026.firebaseapp.com',
  projectId: 'kaikei-2026',
  storageBucket: 'kaikei-2026.firebasestorage.app',
  messagingSenderId: '781196452922',
  appId: '1:781196452922:web:c0bb9d42f0f92b842a4103',
};

// App Check（このサイト以外からのデータベースへのアクセスを弾く）で使う reCAPTCHA Enterprise のキー。
// サイトに埋め込む公開の値で、秘密ではない。空のあいだは App Check を使わない。
export const APP_CHECK_SITE_KEY = '';

// ブラウザで読み込む SDK の版は各 HTML の import map に書く。
// npm の firebase（テストで使う版）と一致しているかは test/unit/static.test.js が検査する。
