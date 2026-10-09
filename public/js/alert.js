// お客さんへの「お渡しできます」の知らせ方：音・振動・画面を消さない設定。
// 音はブラウザの決まりで、利用者が一度タップしたあとでないと鳴らせない。
// 画面を消さない設定（Wake Lock）は、画面が裏に回ると解除されるので、戻ってきたときにかけ直す。

let audio = null;
let wakeLock = null;
let wantWakeLock = false;

export function alertsEnabled() {
  return audio?.state === 'running';
}

// 「お知らせをオンにする」ボタンから呼ぶ。確認のため短く1回鳴らす。
export async function enableAlerts() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (Ctx) {
    audio ??= new Ctx();
    await audio.resume();
    chime(1);
  }
  wantWakeLock = true;
  await keepScreenOn();
}

async function keepScreenOn() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    wakeLock = null; // 非対応・省電力モードなど。お知らせ自体は画面が点いていれば届く
  }
}

document.addEventListener('visibilitychange', () => {
  if (wantWakeLock && document.visibilityState === 'visible') keepScreenOn();
});

// 画面を消さない設定をやめる（お知らせが終わった・更新を止めたとき。電池の節約）
export function releaseScreen() {
  wantWakeLock = false;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

// 呼出の「ピンポン」。高→低の2音を times 回。鳴らせたら true。
export function chime(times = 3) {
  if (!alertsEnabled()) return false;
  for (let i = 0; i < times; i++) {
    const start = audio.currentTime + i * 1.0;
    [[1047, 0], [784, 0.35]].forEach(([freq, offset]) => {
      const t = start + offset;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + 0.65);
    });
  }
  return true;
}

// 振動（Android の Chrome など。iPhone の Safari は非対応）。振動できたら true。
export function vibrate() {
  return navigator.vibrate?.([400, 200, 400, 200, 400]) ?? false;
}

export function screenKeptOn() {
  return wakeLock != null && !wakeLock.released;
}
