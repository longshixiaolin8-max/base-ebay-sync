/** eBay の在庫をこのサービスの数に合わせる (admin-api ebay-stock.ts). */
export interface EbayStockState {
  live: number;
  expected: number;
}

export function ebayStockText({ live, expected }: EbayStockState): string {
  if (live === expected) return `eBay の在庫は ${live} 個で、合っています。`;
  const both = `eBay には ${live} 個と出ていますが、このサービスの在庫では ${expected} 個のはずです。`;
  if (live > expected) return `${both}このままだと、無い分まで売れてしまうことがあります。`;
  return `${both}eBay で売れた直後は、注文が届くまで少なく見えます。「注文」に出ていないか確かめてください。売れた分をまた売りに出さないよう、ここからは増やせません。`;
}

export function ebayStockConfirm({ live, expected }: EbayStockState): string {
  const end = expected === 0 ? "eBay では買えなくなります。" : "";
  return `eBay の在庫を ${live} 個から ${expected} 個に減らします。${end}BASE の在庫は変わりません。よろしいですか?`;
}
