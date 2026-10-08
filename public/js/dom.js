// DOM を組み立てる小さなヘルパー。文字列は必ずテキストノードとして入る（innerHTML は使わない）。

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

export const yen = (n) => `¥${n.toLocaleString('ja-JP')}`;

export function clockOf(ts) {
  return ts ? ts.toDate().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '…';
}

// ボタンを押している間は二重に押せないようにし、失敗したら errorEl に理由を出す。
// 成功したときは、既定ではボタンを戻さない（画面は Firestore の更新で描き直される）。
// 描き直されないボタン（管理画面の固定のボタンなど）は reenable: true で戻す。
export async function act(button, fn, errorEl, { reenable = false } = {}) {
  button.disabled = true;
  errorEl.textContent = '';
  try {
    await fn();
    if (reenable) button.disabled = false;
  } catch (err) {
    errorEl.textContent = messageFor(err);
    button.disabled = false;
  }
}

// Firestore のエラーを店員向けの文に直す
export function messageFor(err) {
  if (err?.code === 'permission-denied') {
    return 'この端末のアカウントには権限がありません。ログアウトして店員アカウントでログインし直してください';
  }
  if (err?.code === 'unavailable') return '通信できません。紙の控えで受け付けてください';
  return err?.message || String(err);
}
