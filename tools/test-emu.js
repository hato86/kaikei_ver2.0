// Firestore エミュレータを起動してルール・会計のテスト（test/emu/）を実行する。
// 画面確認用のエミュレータ（npm run emu）が動いていると、ここで停止される点に注意。

import { spawnSync } from 'node:child_process';
import { stopLeftoverEmulators } from './emu-common.js';

stopLeftoverEmulators();
// テストファイルは同じエミュレータのデータを共有するので、並列にせず1ファイルずつ実行する
// （並列だと他ファイルの初期化・投入データが混ざる）
const result = spawnSync(
  'npx firebase emulators:exec --only firestore --project demo-kaikei "node --test --test-concurrency=1 test/emu/"',
  { stdio: 'inherit', shell: true },
);
stopLeftoverEmulators();
process.exit(result.status ?? 1);
