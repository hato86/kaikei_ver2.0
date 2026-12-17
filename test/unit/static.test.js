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

// ページの入口スクリプトから相対 import をたどり、'firebase/...' のような外部の指定子を集める
function bareImportsOf(entryUrl) {
  const visited = new Set();
  const bare = new Set();
  const walk = (url) => {
    if (visited.has(url.href)) return;
    visited.add(url.href);
    const src = readFileSync(url, 'utf8');
    for (const m of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith('.')) walk(new URL(spec, url));
      else bare.add(spec);
    }
  };
  walk(entryUrl);
  return bare;
}

function pageInfo(f) {
  const html = readFileSync(new URL(f, pub), 'utf8');
  const entry = html.match(/<script type="module" src="([^"]+)"/)?.[1];
  const mapText = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1];
  return {
    entry,
    imports: entry ? bareImportsOf(new URL(entry, pub)) : new Set(),
    map: mapText ? JSON.parse(mapText).imports : {},
  };
}

test('各ページの import map が、読み込む外部モジュールを全部 npm と同じ版で指している', () => {
  const modulePages = pages().filter((f) => pageInfo(f).entry);
  assert.ok(modulePages.length > 0);
  for (const f of modulePages) {
    const { imports, map } = pageInfo(f);
    for (const spec of imports) assert.ok(map[spec], `${f}: ${spec} が import map にない`);
    for (const [spec, url] of Object.entries(map)) {
      assert.ok(url.includes(`/firebasejs/${npmVersion}/`), `${f}: ${spec} の版が ${npmVersion} でない (${url})`);
    }
  }
});

test('お客さん用ページはログイン（firebase/auth）を読み込まず、店員画面は読み込む', () => {
  for (const f of ['call.html', 'monitor.html']) {
    const { imports, map } = pageInfo(f);
    assert.ok(imports.has('firebase/firestore'), `${f}: firestore を読み込んでいない`);
    assert.ok(!imports.has('firebase/auth') && !map['firebase/auth'], `${f}: auth を読み込んでいる`);
  }
  // 店員画面で auth が見つかること = 上の import のたどり方が機能していることの確認も兼ねる
  for (const f of ['register.html', 'kitchen.html', 'handover.html', 'admin.html']) {
    assert.ok(pageInfo(f).imports.has('firebase/auth'), `${f}: auth が見つからない`);
  }
});

test('public/js で innerHTML を使っていない（注文データは textContent で表示する）', () => {
  const dir = new URL('js/', pub);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(src, /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/, f);
  }
});
