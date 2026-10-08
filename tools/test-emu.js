// Firestore エミュレータを起動してルールテスト（test/emu/）を実行する。
// Windows では emulators:exec の終了後もエミュレータの Java 本体が残り、
// 次回の起動が "port taken" で失敗する。そのため実行の前後で demo-kaikei のエミュレータだけを停止する。

import { execFileSync, spawnSync } from 'node:child_process';

function stopLeftoverEmulator() {
  if (process.platform !== 'win32') return;
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='java.exe'\" | " +
    "Where-Object { $_.CommandLine -match 'cloud-firestore-emulator' -and $_.CommandLine -match 'demo-kaikei' } | " +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }';
  const pids = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim();
  if (pids) console.log(`残っていたエミュレータを停止しました (PID ${pids.split(/\s+/).join(', ')})`);
}

stopLeftoverEmulator();
// テストファイルは同じエミュレータのデータを共有するので、並列にせず1ファイルずつ実行する
// （並列だと他ファイルの初期化・投入データが混ざる）
const result = spawnSync(
  'npx firebase emulators:exec --only firestore --project demo-kaikei "node --test --test-concurrency=1 test/emu/"',
  { stdio: 'inherit', shell: true },
);
stopLeftoverEmulator();
process.exit(result.status ?? 1);
