// エミュレータ関連の共通処理

import { execFileSync } from 'node:child_process';

// Windows では firebase の終了後もエミュレータの Java 本体が残り、次回の起動が "port taken" で失敗する。
// demo-kaikei の Firestore エミュレータだけを狙って停止する（他の Java プロセスには触らない）。
export function stopLeftoverEmulators() {
  if (process.platform !== 'win32') return;
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='java.exe'\" | " +
    "Where-Object { $_.CommandLine -match 'cloud-firestore-emulator' -and $_.CommandLine -match 'demo-kaikei' } | " +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }';
  const pids = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim();
  if (pids) console.log(`残っていたエミュレータを停止しました (PID ${pids.split(/\s+/).join(', ')})`);
}
