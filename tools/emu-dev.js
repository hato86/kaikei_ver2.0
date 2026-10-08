// 画面確認用にエミュレータ（Firestore・Auth・Hosting）を起動し、店員アカウントと在庫を投入する。
// 投入する店員アカウントはエミュレータの中だけに存在する（本番の Authentication には無い）。
// UID は staff-uids.json と同じにして、本番と同じルールのまま画面を確認できるようにする。

import { spawn } from 'node:child_process';
import { stopLeftoverEmulators } from './emu-common.js';
import { readStaffUids } from './rules.js';

const PROJECT = 'demo-kaikei';
const EMU_STAFF = { email: 'staff@example.test', password: 'emulator-only-pass' };
const AUTH = 'http://127.0.0.1:9099';
const FIRESTORE = 'http://127.0.0.1:8080';
const HOSTING = 'http://127.0.0.1:5000';

stopLeftoverEmulators();
const child = spawn(`npx firebase emulators:start --only firestore,auth,hosting --project ${PROJECT}`,
  { stdio: 'inherit', shell: true });
const shutdown = () => { child.kill(); stopLeftoverEmulators(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
child.on('exit', (code) => { stopLeftoverEmulators(); process.exit(code ?? 0); });

async function waitUntilUp(url, timeoutMs = 120000) {
  const start = Date.now();
  for (;;) {
    try { await fetch(url); return; } catch { /* まだ起動していない */ }
    if (Date.now() - start > timeoutMs) throw new Error(`${url} が起動しませんでした`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function post(url, method, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }, // エミュレータの管理者扱い
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
}

await Promise.all([AUTH, FIRESTORE, HOSTING].map((u) => waitUntilUp(u)));
await post(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, 'POST',
  { localId: readStaffUids().staff, ...EMU_STAFF });
await post(`${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents/stock/current`, 'PATCH',
  { fields: { potato_g: { integerValue: '5000' }, nugget_pcs: { integerValue: '300' } } });
console.log(`\n[emu-dev] 準備完了: ${HOSTING.replace('127.0.0.1', 'localhost')}/register.html`);
console.log(`[emu-dev] 店員ログイン（エミュレータ専用）: ${EMU_STAFF.email} / ${EMU_STAFF.password}`);
