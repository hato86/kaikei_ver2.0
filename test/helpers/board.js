// エミュレータのテスト用: お客さん用の一覧（まとめ表 board/current）と、
// 札（tickets）から作り直した表を、比べられる形（発行時刻はミリ秒）で読む。

import { doc, getDoc, getDocs, collection } from 'firebase/firestore';
import { boardFromTickets } from '../../public/js/logic.js';

const millis = (v) => (typeof v?.toMillis === 'function' ? v.toMillis() : v ?? null);

export async function readBoardAndTickets(env) {
  let board;
  let tickets;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const b = await getDoc(doc(db, 'board', 'current'));
    const entries = b.exists() ? (b.data().tickets ?? {}) : {};
    board = Object.fromEntries(Object.entries(entries).map(([n, v]) => [n, { s: v.s, at: millis(v.at) }]));
    tickets = (await getDocs(collection(db, 'tickets'))).docs
      .map((d) => ({ n: Number(d.id), status: d.data().status, issuedAt: millis(d.data().issuedAt) }));
  });
  return { board, expected: boardFromTickets(tickets) };
}
