// 画面に出す QR を、描く図形（SVG の path）から画像に戻して jsQR で読み取り直し、URL と突き合わせる。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import jsQR from 'jsqr';
import { callUrl, qrMatrix, qrPath } from '../../public/js/qr.js';

const ORIGIN = 'https://kaikei-2026.web.app';
const SCALE = 6; // 1マス = 6px

// path の「Mx y」を読んで黒いマスを塗った RGBA 画像を作り、jsQR で読み取る（画面に描くものと同じ path を使う）
function decodePath(d, moduleCount) {
  const size = (moduleCount + 8) * SCALE;
  const px = new Uint8ClampedArray(size * size * 4).fill(255);
  for (const [, x, y] of d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < SCALE; dy++) {
      for (let dx = 0; dx < SCALE; dx++) {
        const i = ((Number(y) * SCALE + dy) * size + Number(x) * SCALE + dx) * 4;
        px[i] = px[i + 1] = px[i + 2] = 0;
      }
    }
  }
  return jsQR(px, size, size)?.data ?? null;
}

const roundTrip = (text) => {
  const m = qrMatrix(text);
  return decodePath(qrPath(m), m.length);
};

test('呼出ページの URL', () => {
  assert.equal(callUrl(ORIGIN, 23), 'https://kaikei-2026.web.app/call.html?n=23');
  assert.equal(callUrl(ORIGIN), 'https://kaikei-2026.web.app/call.html');
  assert.equal(callUrl('http://localhost:5000', 1), 'http://localhost:5000/call.html?n=1');
});

test('札 1〜50 番と 999 番、番号なしの QR を読み取り直すと URL が一致する', () => {
  const texts = [...Array.from({ length: 50 }, (_, i) => callUrl(ORIGIN, i + 1)), callUrl(ORIGIN, 999), callUrl(ORIGIN)];
  const mismatched = texts.filter((t) => roundTrip(t) !== t);
  assert.deepEqual(mismatched, []);
  assert.equal(texts.length, 52);
});

test('path は黒いマスの数だけ四角を書いている', () => {
  const m = qrMatrix(callUrl(ORIGIN, 7));
  const dark = m.flat().filter(Boolean).length;
  assert.equal(qrPath(m).match(/h1v1h-1z/g).length, dark);
});

// jsQR は鏡写し（縦横を入れ替えた QR）でも読めてしまうので、読み取りだけでは向きの間違いを見落とす。
// 描いた黒マスの位置が、ライブラリの作ったマス目と完全に同じかを別に確かめる。
test('path の黒マスの位置は、マス目と完全に一致する（向き・余白の間違いを検出）', () => {
  for (const n of [1, 7, 23, 50, null]) {
    const m = qrMatrix(callUrl(ORIGIN, n));
    const drawn = new Set([...qrPath(m).matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => `${x},${y}`));
    const expected = new Set();
    m.forEach((row, r) => row.forEach((dark, c) => { if (dark) expected.add(`${c + 4},${r + 4}`); }));
    assert.deepEqual(drawn, expected, `n=${n}`);
  }
});

test('読み取りの検算道具が、違う QR は違う URL として読む（いつも同じ答えを返していない）', () => {
  assert.equal(roundTrip(callUrl(ORIGIN, 5)), callUrl(ORIGIN, 5));
  assert.notEqual(roundTrip(callUrl(ORIGIN, 5)), callUrl(ORIGIN, 6));
  assert.equal(decodePath('', 29), null); // 真っ白な画像からは何も読めない
});

test('同梱した qrcode-generator は npm の配布物と1バイトも違わない', () => {
  const vendored = readFileSync(new URL('../../public/vendor/qrcode-generator-2.0.4.mjs', import.meta.url));
  const original = readFileSync(new URL('../../node_modules/qrcode-generator/dist/qrcode.mjs', import.meta.url));
  const version = JSON.parse(readFileSync(new URL('../../node_modules/qrcode-generator/package.json', import.meta.url), 'utf8')).version;
  assert.equal(version, '2.0.4');
  assert.ok(vendored.equals(original));
});
