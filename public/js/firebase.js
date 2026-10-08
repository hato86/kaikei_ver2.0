// 店員画面用の初期化。firebase-core.js に Authentication（店員ログイン）を足す。
// お客さん用ページは firebase-core.js だけを使う（ログインの部品を読み込まない）。

import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { app, db, IS_EMULATOR, EMU_HOST } from './firebase-core.js';

export { db, IS_EMULATOR };
export const auth = getAuth(app);

if (IS_EMULATOR) connectAuthEmulator(auth, `http://${EMU_HOST}:9099`, { disableWarnings: true });
