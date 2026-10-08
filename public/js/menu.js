// メニュー定義。商品・価格・在庫消費量の変更はこのファイルだけで行う。
// usage のキーは STOCK_ITEMS のキーと一致させること。

export const STOCK_ITEMS = {
  potato_g: { label: 'ポテト', unit: 'g' },
  nugget_pcs: { label: 'ナゲット', unit: '個' },
};

export const PRODUCTS = [
  { id: 'potato', name: 'ポテト', price: 400, usage: { potato_g: 130 } },
  { id: 'nugget', name: 'チキンナゲット', price: 400, usage: { nugget_pcs: 5 } },
  { id: 'set', name: 'セット', price: 600, usage: { potato_g: 90, nugget_pcs: 3 } },
];

// 在庫表示の「約何食分」に使う1食あたりの量（単品の量）
export const PORTION = { potato_g: 130, nugget_pcs: 5 };
