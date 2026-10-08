// Firebase の初期化。本番のドメイン以外（localhost・LAN の IP など）で開いたときは
// すべてエミュレータに接続する。開発中に本番のデータへ書き込まないよう、安全側に倒している。

import { initializeApp } from 'firebase/app';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { firebaseConfig } from './firebase-config.js';

const PRODUCTION_HOSTS = ['kaikei-2026.web.app', 'kaikei-2026.firebaseapp.com'];
export const IS_EMULATOR = !PRODUCTION_HOSTS.includes(location.hostname);
// localhost は IPv6 (::1) に解決されてエミュレータに届かないことがあるので 127.0.0.1 に置き換える
const EMU_HOST = ['', 'localhost'].includes(location.hostname) ? '127.0.0.1' : location.hostname;

// エミュレータは demo- で始まるプロジェクトIDで動かす（本番サービスに誤って接続しない）
const app = initializeApp(IS_EMULATOR ? { ...firebaseConfig, projectId: 'demo-kaikei' } : firebaseConfig);

export const db = getFirestore(app);
export const auth = getAuth(app);

if (IS_EMULATOR) {
  connectFirestoreEmulator(db, EMU_HOST, 8080);
  connectAuthEmulator(auth, `http://${EMU_HOST}:9099`, { disableWarnings: true });
}
