// Firebase アプリと Firestore の初期化。ログイン不要のお客さん用ページと店員画面で共通。
// 本番のドメイン以外（localhost・LAN の IP など）で開いたときは、すべてエミュレータに接続する。
// 開発中に本番のデータへ書き込まないよう、安全側に倒している。

import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { firebaseConfig, APP_CHECK_SITE_KEY } from './firebase-config.js';

const PRODUCTION_HOSTS = ['kaikei-2026.web.app', 'kaikei-2026.firebaseapp.com'];
export const IS_EMULATOR = !PRODUCTION_HOSTS.includes(location.hostname);
// localhost は IPv6 (::1) に解決されてエミュレータに届かないことがあるので 127.0.0.1 に置き換える
export const EMU_HOST = ['', 'localhost'].includes(location.hostname) ? '127.0.0.1' : location.hostname;

// エミュレータは demo- で始まるプロジェクトIDで動かす（本番サービスに誤って接続しない）
export const app = initializeApp(IS_EMULATOR ? { ...firebaseConfig, projectId: 'demo-kaikei' } : firebaseConfig);

// App Check は Firestore を使う前に初期化する（公式の手順）。合格証（トークン）は自動で更新する。
// 練習用（エミュレータ）では使わない。reCAPTCHA のキーには本番のドメインしか登録しないため。
if (!IS_EMULATOR && APP_CHECK_SITE_KEY) {
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY),
    isTokenAutoRefreshEnabled: true,
  });
}

export const db = getFirestore(app);

if (IS_EMULATOR) connectFirestoreEmulator(db, EMU_HOST, 8080);
