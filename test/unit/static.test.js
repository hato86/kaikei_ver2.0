// 公開ファイルの静的チェック。ブラウザを開かなくても分かる種類の間違いをここで止める。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const pub = new URL('../../public/', import.meta.url);
const npmVersion = JSON.parse(
  readFileSync(new URL('../../node_modules/firebase/package.json', import.meta.url), 'utf8'),
).version;

function pages() {
  return readdirSync(pub).filter((f) => f.endsWith('.html'));
}

test('import map の Firebase の版が npm（テストで使う版）と一致する', () => {
  for (const f of pages()) {
    const html = readFileSync(new URL(f, pub), 'utf8');
    if (!html.includes('type="module"')) continue;
    for (const name of ['app', 'firestore', 'auth']) {
      assert.ok(html.includes(`"firebase/${name}": "https://www.gstatic.com/firebasejs/`), `${f}: firebase/${name} の import map がない`);
    }
    const versions = [...html.matchAll(/www\.gstatic\.com\/firebasejs\/([^/]+)\//g)].map((m) => m[1]);
    assert.ok(versions.length > 0, `${f}: Firebase の URL がない`);
    for (const v of versions) assert.equal(v, npmVersion, `${f} の版`);
  }
});

test('public/js で innerHTML を使っていない（注文データは textContent で表示する）', () => {
  const dir = new URL('js/', pub);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(src, /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/, f);
  }
});
