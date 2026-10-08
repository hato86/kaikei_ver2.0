// メニュー定義。商品・価格・在庫消費量の変更はこのファイルだけで行う。
// usage のキーは STOCK_ITEMS のキーと一致させること。

// kitchen: 厨房の集計方法。portions = 盛りの量ごとに皿数を数える / total = 合計を数える
export const STOCK_ITEMS = {
  potato_g: { label: 'ポテト', unit: 'g', kitchen: 'portions' },
  nugget_pcs: { label: 'ナゲット', unit: '個', kitchen: 'total' },
};

export const PRODUCTS = [
  { id: 'potato', name: 'ポテト', note: '130g', price: 400, usage: { potato_g: 130 } },
  { id: 'nugget', name: 'チキンナゲット', note: '5個', price: 400, usage: { nugget_pcs: 5 } },
  { id: 'set', name: 'セット', note: 'ポテト90g＋ナゲット3個', price: 600, usage: { potato_g: 90, nugget_pcs: 3 } },
];

// 在庫表示の「約何食分」に使う1食あたりの量（単品の量）
export const PORTION = { potato_g: 130, nugget_pcs: 5 };

// 店の設定の既定値。Firestore の config/app があればそちらを優先する。
export const DEFAULTS = {
  ticketCount: 50,
  lowStock: { potato_g: 1300, nugget_pcs: 50 },
};
