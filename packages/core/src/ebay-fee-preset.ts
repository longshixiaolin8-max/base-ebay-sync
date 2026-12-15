/**
 * eBay's published standard fees for a seller registered in Japan, selling on ebay.com
 * without an eBay Store -- read from eBay's own fee pages (sources below) on CHECKED_ON.
 * Offered as a one-click choice in the setup; the merchant still confirms it, and can
 * always enter their own schedule instead.
 *
 * Deliberately on the safe side, so a price computed with it never under-counts fees:
 *  - final value fee: 15.3%, the highest *standard* category rate in eBay's table (most
 *    categories are 13.6%, jewelry 15%); per-order fee $0.40 (the >$10 tier; $0.30 below);
 *  - international fee for Japan-registered sellers: 1.35% (before volume discounts);
 *  - eBay also charges its fees on the sales tax the buyer pays, which is not the seller's
 *    revenue: a 2% allowance covers 15.3% on a tax of up to about 13% of the price;
 *  - seller currency conversion charge when paying out in yen: 3.25% ("all other eBay
 *    global countries", which includes Japan).
 * Not included (they depend on the seller): the Below Standard surcharge (+6%, +7% after
 * four months) and the 'item not as described' surcharge (+5%). A seller at those levels
 * must enter their own fees -- the setup page says so.
 */
export const EBAY_FEE_PRESET_CHECKED_ON = "2026-12-15";

export const EBAY_FEE_PRESET_SOURCES = [
  "https://www.ebay.com/help/selling/fees-credits-invoices/selling-fees?id=4822",
  "https://www.ebay.com/help/selling/fees-credits-invoices/international-fees-ebay-global-sellers?id=5224",
] as const;

export interface FeePresetRow {
  label: string;
  rateBps: number;
  fixedUsdCents: number;
}

export const EBAY_STANDARD_FEES_JP: { fees: FeePresetRow[]; payoutFxSpreadBps: number } = {
  fees: [
    { label: "落札手数料（標準カテゴリの最高料率）", rateBps: 1530, fixedUsdCents: 40 },
    { label: "海外取引手数料（日本の出品者）", rateBps: 135, fixedUsdCents: 0 },
    { label: "売上税にかかる手数料の余裕", rateBps: 200, fixedUsdCents: 0 },
  ],
  payoutFxSpreadBps: 325,
};
