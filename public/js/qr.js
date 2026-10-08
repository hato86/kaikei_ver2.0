// お呼び出しページの QR コードを画面に出す（会計後の番号札の画面・店頭モニター）。印刷はしない。
// QR の作成は qrcode-generator（MIT、public/vendor に同梱）。テストも同じファイルを読み、
// 描いた図形を画像に戻して読み取り直し、URL が一致することを確かめている（test/unit/qr.test.js）。

import qrcode from '../vendor/qrcode-generator-2.0.4.mjs';

const MARGIN = 4; // QR の規格で必要な周りの余白（マス数）

export function callUrl(origin, n = null) {
  return n == null ? `${origin}/call.html` : `${origin}/call.html?n=${n}`;
}

// QR のマス目（true = 黒）。誤り訂正は Q（約25%欠けても読める）。画面の映り込みや手ぶれに強くするため。
export function qrMatrix(text, level = 'Q') {
  const qr = qrcode(0, level); // 0 = 大きさ（型番）は文字数に合わせて自動
  qr.addData(text, 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  return Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => qr.isDark(r, c)));
}

// SVG の path データ。黒いマス1つにつき「Mx yh1v1h-1z」を1つ書く（余白ぶんずらす）。
export function qrPath(matrix) {
  let d = '';
  matrix.forEach((row, r) => row.forEach((dark, c) => {
    if (dark) d += `M${c + MARGIN} ${r + MARGIN}h1v1h-1z`;
  }));
  return d;
}

// 画面に置く SVG 要素。大きさは CSS で決める（拡大してもぼやけないよう crispEdges）。
export function qrSvg(text, label) {
  const NS = 'http://www.w3.org/2000/svg';
  const matrix = qrMatrix(text);
  const size = matrix.length + MARGIN * 2;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', size);
  bg.setAttribute('height', size);
  bg.setAttribute('fill', '#fff');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', qrPath(matrix));
  path.setAttribute('fill', '#000');
  svg.append(bg, path);
  svg.dataset.text = text; // 検証用（読み取った結果と突き合わせる）
  return svg;
}
