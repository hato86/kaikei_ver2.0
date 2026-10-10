// 期待値はすべて手計算。メニュー: ポテト400円/130g、ナゲット400円/5個、セット600円/90g+3個

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS } from '../../public/js/menu.js';
import {
  buildOrderItems, orderTotal, orderUsage, checkPayment,
  allocateTicket, businessDay, stockStatus, cookingSummary, kitchenLine,
  parseTicketParam, callView, boardColumns,
  parseAmount, recomputeDaily, compareDaily, ticketBoard, validateSettings,
  stockChange, ticketCounts, salesDayOptions,
  boardLists, boardFromTickets, sameBoard, scrollStep, ticketSearchOrder, predictNextTicket,
} from '../../public/js/logic.js';

test('金額と消費量: ポテト2 + セット1', () => {
  const items = buildOrderItems({ potato: 2, set: 1 });
  assert.equal(orderTotal(items), 1400); // 400*2 + 600
  assert.deepEqual(orderUsage(items), { potato_g: 350, nugget_pcs: 3 }); // 130*2+90, 3
});

test('金額と消費量: ナゲット3 + セット2', () => {
  const items = buildOrderItems({ nugget: 3, set: 2 });
  assert.equal(orderTotal(items), 2400); // 400*3 + 600*2
  assert.deepEqual(orderUsage(items), { potato_g: 180, nugget_pcs: 21 }); // 90*2, 5*3+3*2
});

test('金額と消費量: 3商品1つずつ', () => {
  const items = buildOrderItems({ potato: 1, nugget: 1, set: 1 });
  assert.equal(orderTotal(items), 1400);
  assert.deepEqual(orderUsage(items), { potato_g: 220, nugget_pcs: 8 });
});

test('明細: 数量0は除外し、販売時点の値を複製する', () => {
  const items = buildOrderItems({ potato: 0, nugget: 1 });
  assert.deepEqual(items, [
    { productId: 'nugget', name: 'チキンナゲット', qty: 1, unitPrice: 400, usage: { nugget_pcs: 5 } },
  ]);
  items[0].usage.nugget_pcs = 999;
  assert.equal(PRODUCTS.find((p) => p.id === 'nugget').usage.nugget_pcs, 5);
});

test('明細: 不正な入力は例外', () => {
  assert.throws(() => buildOrderItems({ karaage: 1 }), /存在しない商品/);
  assert.throws(() => buildOrderItems({ potato: 1.5 }), /数量が不正/);
  assert.throws(() => buildOrderItems({ potato: -1 }), /数量が不正/);
});

test('お釣り', () => {
  const items = buildOrderItems({ potato: 2, set: 1 }); // 1400円
  assert.deepEqual(checkPayment(items, 2000), { ok: true, change: 600 });
  assert.deepEqual(checkPayment(items, 1400), { ok: true, change: 0 });
  assert.deepEqual(checkPayment(items, 1000), { ok: false, error: 'お預かりが 400 円足りません' });
  assert.deepEqual(checkPayment(items, NaN), { ok: false, error: 'お預かりが 1400 円足りません' });
  assert.deepEqual(checkPayment([], 1000), { ok: false, error: '商品が選択されていません' });
  assert.deepEqual(checkPayment(items, 1500.5), { ok: false, error: 'お預かりは1円単位の整数で入力してください' });
});

// used に入っている番号を使用中として扱う isFree を作る。呼ばれた番号も記録する。
function freeExcept(used) {
  const calls = [];
  const isFree = async (n) => { calls.push(n); return !used.has(n); };
  return { isFree, calls };
}

test('札の割り当て: 循環の基本', async () => {
  assert.equal(await allocateTicket(0, 50, freeExcept(new Set()).isFree), 1);
  assert.equal(await allocateTicket(50, 50, freeExcept(new Set()).isFree), 1);
  const f = freeExcept(new Set());
  assert.equal(await allocateTicket(23, 50, f.isFree), 24);
  assert.deepEqual(f.calls, [24]); // 空いていれば読み取りは1回
});

test('札の割り当て: 使用中を飛ばす', async () => {
  assert.equal(await allocateTicket(10, 50, freeExcept(new Set([11, 12, 13])).isFree), 14);
  assert.equal(await allocateTicket(49, 50, freeExcept(new Set([50])).isFree), 1);
  const f = freeExcept(new Set([49, 50, 1, 2]));
  assert.equal(await allocateTicket(48, 50, f.isFree), 3);
  assert.deepEqual(f.calls, [49, 50, 1, 2, 3]);
});

test('札の割り当て: 1周して自分に戻る・全部使用中・範囲外', async () => {
  const all = new Set(Array.from({ length: 50 }, (_, i) => i + 1));
  const onlyFive = new Set([...all].filter((n) => n !== 5));
  assert.equal(await allocateTicket(5, 50, freeExcept(onlyFive).isFree), 5);
  const f = freeExcept(all);
  assert.equal(await allocateTicket(17, 50, f.isFree), null);
  assert.equal(f.calls.length, 50);
  assert.equal(await allocateTicket(60, 50, freeExcept(new Set()).isFree), 1);
});

test('営業日は日本時間の日付', () => {
  assert.equal(businessDay(new Date('2026-10-31T14:59:59Z')), '2026-10-31'); // JST 23:59:59
  assert.equal(businessDay(new Date('2026-10-31T15:00:00Z')), '2026-11-01'); // JST 00:00:00
  assert.equal(businessDay(new Date('2026-10-31T00:00:00+09:00')), '2026-10-31');
});

test('在庫表示', () => {
  const th = { potato_g: 1300, nugget_pcs: 50 };
  assert.deepEqual(stockStatus({ potato_g: 1300, nugget_pcs: 49 }, th), {
    potato_g: { value: 1300, portions: 10, low: false },
    nugget_pcs: { value: 49, portions: 9, low: true },
  });
  assert.deepEqual(stockStatus({ potato_g: -50 }, th), {
    potato_g: { value: -50, portions: 0, low: true },
    nugget_pcs: { value: 0, portions: 0, low: true },
  });
});

test('厨房の集計: ナゲットは合計個数、ポテトは盛りの量ごとの皿数', () => {
  const orders = [
    { items: buildOrderItems({ potato: 2, set: 1 }) },
    { items: buildOrderItems({ nugget: 3, set: 2 }) },
    { status: 'cooking' }, // items の無い壊れた注文は無視する
  ];
  // ナゲット: セット1×3 + ナゲット3×5 + セット2×3 = 3 + 15 + 6 = 24
  // ポテト: 130g が 2皿、90g がセット 1 + 2 = 3皿
  assert.deepEqual(cookingSummary(orders), { potato_g: { 130: 2, 90: 3 }, nugget_pcs: 24 });
  assert.deepEqual(cookingSummary([]), { potato_g: {}, nugget_pcs: 0 });
});

test('厨房の1行: 単品は量、セットは中身', () => {
  const [potato, nugget, set] = buildOrderItems({ potato: 2, nugget: 1, set: 3 });
  assert.equal(kitchenLine(potato), 'ポテト × 2（130g）');
  assert.equal(kitchenLine(nugget), 'チキンナゲット × 1（5個）');
  assert.equal(kitchenLine(set), 'セット × 3（ポテト90g＋ナゲット3個）');
});

test('URL の札番号: 1〜999 の整数だけ受け付ける', () => {
  assert.equal(parseTicketParam('23'), 23);
  assert.equal(parseTicketParam('1'), 1);
  assert.equal(parseTicketParam('999'), 999);
  assert.equal(parseTicketParam('023'), 23);
  for (const bad of ['0', '000', '-1', '1.5', 'abc', '', '1000', ' 2', null, undefined]) {
    assert.equal(parseTicketParam(bad), null, `${bad}`);
  }
});

test('お客さんページの表示: 最初に開いたとき', () => {
  assert.deepEqual(callView(null, null), { view: 'idle', seen: null }); // 札のデータが無い
  assert.deepEqual(callView({ status: 'free', issuedAt: 100 }, null), { view: 'idle', seen: null });
  assert.deepEqual(callView({ status: 'cooking', issuedAt: 100 }, null), { view: 'cooking', seen: 100 });
  assert.deepEqual(callView({ status: 'ready', issuedAt: 100 }, null), { view: 'ready', seen: 100 });
});

test('お客さんページの表示: 同じ札を見続けている間', () => {
  assert.deepEqual(callView({ status: 'cooking', issuedAt: 100 }, 100), { view: 'cooking', seen: 100 });
  assert.deepEqual(callView({ status: 'ready', issuedAt: 100 }, 100), { view: 'ready', seen: 100 });
  assert.deepEqual(callView({ status: 'free', issuedAt: 100 }, 100), { view: 'done', seen: 100 }); // 受け取り済み
});

test('お客さんページの表示: 札が次の人に渡ったら、前の人には「受け取り済み」', () => {
  assert.deepEqual(callView({ status: 'cooking', issuedAt: 200 }, 100), { view: 'done', seen: 100 });
  assert.deepEqual(callView({ status: 'ready', issuedAt: 200 }, 100), { view: 'done', seen: 100 });
  assert.deepEqual(callView(null, 100), { view: 'done', seen: 100 }); // 札のデータが消された
});

test('呼出モニター: 発行の古い順に2列へ分ける', () => {
  const tickets = [
    { n: 3, status: 'ready', issuedAt: 30 },
    { n: 50, status: 'cooking', issuedAt: 10 },
    { n: 1, status: 'cooking', issuedAt: 20 },
    { n: 2, status: 'ready', issuedAt: 25 },
    { n: 4, status: 'free', issuedAt: 5 },
  ];
  assert.deepEqual(boardColumns(tickets), { cooking: [50, 1], ready: [2, 3] });
  assert.deepEqual(boardColumns([]), { cooking: [], ready: [] });
});

test('管理画面の数値入力', () => {
  assert.equal(parseAmount('500'), 500);
  assert.equal(parseAmount('１２０'), 120); // 全角
  assert.equal(parseAmount('　１２０　'), 120); // 全角の空白
  assert.equal(parseAmount('1.5'), null);
  assert.equal(parseAmount(' 42 '), 42);
  assert.equal(parseAmount('0'), 0);
  for (const bad of ['-1', '1.5', '', 'abc', '10000000', '1e3', null]) assert.equal(parseAmount(bad), null, `${bad}`);
  assert.equal(parseAmount('0', { min: 1 }), null);
  assert.equal(parseAmount('1000', { max: 999 }), null);
});

test('売上の数え直し: 取消は件数だけ数え、売上と商品数から除く', () => {
  const orders = [
    { status: 'cooking', total: 1400, items: buildOrderItems({ potato: 2, set: 1 }) },
    { status: 'cancelled', total: 2400, items: buildOrderItems({ nugget: 3, set: 2 }) },
    { status: 'served', total: 400, items: buildOrderItems({ nugget: 1 }) },
  ];
  // 会計3件・取消1件、売上 1400 + 400 = 1800、商品 ポテト2・セット1・ナゲット1
  assert.deepEqual(recomputeDaily(orders), {
    revenue: 1800, orders: 3, cancelled: 1, byProduct: { potato: 2, set: 1, nugget: 1 },
  });
  assert.deepEqual(recomputeDaily([]), { revenue: 0, orders: 0, cancelled: 0, byProduct: {} });
});

test('売上の検算: 食い違いだけを返し、無い項目は 0 とみなす', () => {
  const re = { revenue: 1800, orders: 3, cancelled: 1, byProduct: { potato: 2, set: 1, nugget: 1 } };
  assert.deepEqual(compareDaily({ revenue: 1800, orders: 3, cancelled: 1, byProduct: { potato: 2, set: 1, nugget: 1, extra: 0 } }, re), []);
  assert.deepEqual(compareDaily({ revenue: 1700, orders: 3, cancelled: 1, byProduct: { potato: 2, set: 2, nugget: 1 } }, re), [
    { field: 'revenue', stored: 1700, recomputed: 1800 },
    { field: 'byProduct.set', stored: 2, recomputed: 1 },
  ]);
  assert.deepEqual(compareDaily(undefined, recomputeDaily([])), []); // 記録が無い日 = 0件
});

test('札の一覧: 持ち主の注文が無い使用中の札は orphan、範囲外でも使用中なら出す', () => {
  const tickets = [
    { n: 1, status: 'cooking', issuedAt: 100 },
    { n: 2, status: 'ready', issuedAt: 200 },
    { n: 3, status: 'disabled', issuedAt: 50 },
    { n: 4, status: 'cooking', issuedAt: 400 },
    { n: 7, status: 'ready', issuedAt: 700 },
  ];
  const active = [
    { id: 'a', ticket: 1, createdAt: 100 },
    { id: 'b', ticket: 2, createdAt: 200 },
    { id: 'c', ticket: 4, createdAt: 999 }, // 札4を持っているが発行時刻が違う＝別の注文
  ];
  assert.deepEqual(ticketBoard(tickets, active, 5), [
    { n: 1, state: 'cooking', orderId: 'a' },
    { n: 2, state: 'ready', orderId: 'b' },
    { n: 3, state: 'disabled' },
    { n: 4, state: 'orphan', issuedAt: 400 },
    { n: 5, state: 'free' },
    { n: 7, state: 'orphan', issuedAt: 700 },
  ]);
  // 注文をまだ読み込んでいない（null）間は、使用中の札を「持ち主なし」にしない
  assert.deepEqual(ticketBoard(tickets, null, 5).map((t) => t.state), ['cooking', 'ready', 'disabled', 'cooking', 'free', 'ready']);
});

test('設定の入力チェック', () => {
  assert.deepEqual(validateSettings({ ticketCount: '50', potato_g: '1300', nugget_pcs: '50' }),
    { ok: true, value: { ticketCount: 50, lowStock: { potato_g: 1300, nugget_pcs: 50 } } });
  assert.match(validateSettings({ ticketCount: '0', potato_g: '1', nugget_pcs: '1' }).error, /札の枚数/);
  assert.match(validateSettings({ ticketCount: '50', potato_g: '', nugget_pcs: '1' }).error, /警告ライン/);
});

test('在庫の操作の結果: 補充は足し、数え直しは数えた値に合わせる', () => {
  assert.deepEqual(stockChange(4650, 'refill', 500), { before: 4650, after: 5150, delta: 500 });
  assert.deepEqual(stockChange(4650, 'count', 4800), { before: 4650, after: 4800, delta: 150 });
  assert.deepEqual(stockChange(4650, 'count', 4500), { before: 4650, after: 4500, delta: -150 });
  assert.deepEqual(stockChange(-50, 'count', 0), { before: -50, after: 0, delta: 50 }); // 売りすぎでマイナスになっていた場合
});

test('番号札の件数', () => {
  const board = [
    { n: 1, state: 'cooking' }, { n: 2, state: 'ready' }, { n: 3, state: 'disabled' },
    { n: 4, state: 'orphan' }, { n: 5, state: 'free' }, { n: 6, state: 'free' },
  ];
  assert.deepEqual(ticketCounts(board), { free: 2, inUse: 2, disabled: 1, orphan: 1 });
  assert.deepEqual(ticketCounts([]), { free: 0, inUse: 0, disabled: 0, orphan: 0 });
});

test('売上の日付の選択肢: 今日を必ず含め、重複なしで新しい順', () => {
  assert.deepEqual(salesDayOptions(['2026-10-08', '2026-10-09'], '2026-10-09'), ['2026-10-09', '2026-10-08']);
  assert.deepEqual(salesDayOptions(['2026-10-08'], '2026-10-31'), ['2026-10-31', '2026-10-08']);
  assert.deepEqual(salesDayOptions([], '2026-10-31'), ['2026-10-31']);
});

test('まとめ表の一覧: 発行の古い順に2列', () => {
  const entries = {
    3: { s: 'ready', at: 30 }, 50: { s: 'cooking', at: 10 }, 1: { s: 'cooking', at: 20 }, 2: { s: 'ready', at: 25 },
  };
  assert.deepEqual(boardLists(entries), { cooking: [50, 1], ready: [2, 3] });
  assert.deepEqual(boardLists(undefined), { cooking: [], ready: [] });
});

test('札からまとめ表を作る: 使用中の札だけ', () => {
  const tickets = [
    { n: 1, status: 'cooking', issuedAt: 100 }, { n: 2, status: 'ready', issuedAt: 200 },
    { n: 3, status: 'free', issuedAt: 50 }, { n: 4, status: 'disabled', issuedAt: null },
  ];
  assert.deepEqual(boardFromTickets(tickets), { 1: { s: 'cooking', at: 100 }, 2: { s: 'ready', at: 200 } });
});

test('まとめ表の比較', () => {
  const a = { 1: { s: 'cooking', at: 100 }, 2: { s: 'ready', at: 200 } };
  assert.equal(sameBoard(a, { 2: { s: 'ready', at: 200 }, 1: { s: 'cooking', at: 100 } }), true); // 順番は関係ない
  assert.equal(sameBoard(a, { 1: { s: 'cooking', at: 100 } }), false); // 足りない
  assert.equal(sameBoard(a, { ...a, 3: { s: 'cooking', at: 300 } }), false); // 多い
  assert.equal(sameBoard(a, { ...a, 2: { s: 'cooking', at: 200 } }), false); // 状態が違う
  assert.equal(sameBoard(a, { ...a, 2: { s: 'ready', at: 999 } }), false); // 発行時刻が違う（別の人の札）
  assert.equal(sameBoard({}, undefined), true);
});

test('厨房の1行: 中身の並び順がデータごとに違っても、同じ書き方になる', () => {
  const fromDevice = { name: 'セット', qty: 1, usage: { potato_g: 90, nugget_pcs: 3 } };
  const fromFirestore = { name: 'セット', qty: 1, usage: { nugget_pcs: 3, potato_g: 90 } }; // キーの順が逆
  assert.equal(kitchenLine(fromDevice), 'セット × 1（ポテト90g＋ナゲット3個）');
  assert.equal(kitchenLine(fromFirestore), 'セット × 1（ポテト90g＋ナゲット3個）');
});

test('モニターの自動スクロール: 上で止まる → 下へ → 下で止まる → 上へ戻る', () => {
  const opt = { max: 100, speed: 50, pauseMs: 3000 }; // 下へ 50px/秒、上へ 200px/秒
  let st = scrollStep(undefined, { ...opt, now: 0, dt: 0 });
  assert.deepEqual(st, { phase: 'top', pos: 0, since: 0 });
  st = scrollStep(st, { ...opt, now: 2999, dt: 16 });
  assert.equal(st.phase, 'top'); // 3秒たつまでは止まったまま
  st = scrollStep(st, { ...opt, now: 3000, dt: 16 });
  assert.deepEqual(st, { phase: 'down', pos: 0, since: 3000 });
  st = scrollStep(st, { ...opt, now: 4000, dt: 1000 });
  assert.equal(st.pos, 50); // 1秒で 50px 下へ
  st = scrollStep(st, { ...opt, now: 5000, dt: 1000 });
  assert.deepEqual(st, { phase: 'bottom', pos: 100, since: 5000 }); // 一番下（ちょうど max）で止まる
  st = scrollStep(st, { ...opt, now: 8000, dt: 16 });
  assert.equal(st.phase, 'up');
  st = scrollStep(st, { ...opt, now: 8250, dt: 250 });
  assert.equal(st.pos, 50); // 戻りは4倍速
  st = scrollStep(st, { ...opt, now: 8500, dt: 250 });
  assert.deepEqual(st, { phase: 'top', pos: 0, since: 8500 });
});

test('モニターの自動スクロール: 入りきるようになったら一番上、下が縮んだら詰める', () => {
  const opt = { speed: 50, pauseMs: 3000 };
  assert.deepEqual(scrollStep({ phase: 'down', pos: 40, since: 0 }, { ...opt, max: 0, now: 10, dt: 16 }), { phase: 'top', pos: 0, since: 10 });
  assert.deepEqual(scrollStep({ phase: 'down', pos: 80, since: 0 }, { ...opt, max: 50, now: 10, dt: 16 }), { phase: 'bottom', pos: 50, since: 10 });
  assert.equal(scrollStep({ phase: 'bottom', pos: 80, since: 0 }, { ...opt, max: 50, now: 10, dt: 16 }).pos, 50);
});

test('札を探す順番: 前回の次から1周（50の次は1）', () => {
  assert.deepEqual(ticketSearchOrder(0, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(ticketSearchOrder(3, 5), [4, 5, 1, 2, 3]);
  assert.deepEqual(ticketSearchOrder(5, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(ticketSearchOrder(9, 5), [1, 2, 3, 4, 5]); // 範囲外は1番から
});

test('次に渡す番号札: 会計と同じく、使用中・停止中を飛ばす', () => {
  const status = { 36: 'cooking', 37: 'disabled', 38: 'free' };
  const statusOf = (n) => status[n];
  assert.equal(predictNextTicket(0, 50, () => undefined), 1); // 番号を1番に戻した直後
  assert.equal(predictNextTicket(35, 50, statusOf), 38); // 36 調理中・37 停止中を飛ばす
  assert.equal(predictNextTicket(50, 50, (n) => (n === 1 ? 'ready' : undefined)), 2); // 50 の次は 1、使用中なので 2
  assert.equal(predictNextTicket(3, 3, () => 'cooking'), null); // 空きなし
});

test('次に渡す番号札の予告と、実際の割り当ては同じ番号になる', async () => {
  const status = { 1: 'ready', 2: 'free', 4: 'disabled', 5: 'cooking' };
  for (const last of [0, 1, 3, 4, 5, 9]) {
    const predicted = predictNextTicket(last, 6, (n) => status[n]);
    const allocated = await allocateTicket(last, 6, async (n) => status[n] == null || status[n] === 'free');
    assert.equal(predicted, allocated, `last=${last}`);
  }
});
