// firestore.rules.template に staff-uids.json の UID を埋め込んで firestore.rules を生成する。
// ルールテストも buildRules() で同じ文字列を作るので、テストと本番のルールは常に一致する。

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

export function readStaffUids() {
  return JSON.parse(readFileSync(new URL('staff-uids.json', root), 'utf8'));
}

export function buildRules(uids = readStaffUids()) {
  // ルール文字列に埋め込むので、引用符などが混ざらないよう文字種を制限する
  for (const key of ['staff', 'admin']) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uids[key] ?? '')) {
      throw new Error(`staff-uids.json の ${key} が不正です: ${uids[key]}`);
    }
  }
  if (uids.staff === uids.admin) throw new Error('staff と admin に同じ UID は使えません');
  const template = readFileSync(new URL('firestore.rules.template', root), 'utf8');
  return template.replaceAll('__STAFF_UID__', uids.staff).replaceAll('__ADMIN_UID__', uids.admin);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL('firestore.rules', root), buildRules());
  console.log('firestore.rules を生成しました');
}
