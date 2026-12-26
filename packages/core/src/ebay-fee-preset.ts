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

/**
 * eBay's insertion fee for a seller without an eBay Store, from the same fee page
 * (EBAY_FEE_PRESET_SOURCES[0]) on EBAY_INSERTION_FEE_CHECKED_ON: "Every month, you get up to
 * 250 zero insertion fee listings" and, for most categories, "then $0.35 per listing". It is
 * charged when a listing is created, again on every relist and on every monthly renewal of a
 * Good 'Til Cancelled listing, and is not refunded if the item does not sell. eBay bills the
 * seller's own eBay account; this service never charges it. It is not in the price
 * calculation (it is not tied to a sale), so sellers are told about it before listing.
 */
export const EBAY_INSERTION_FEE_CHECKED_ON = "2026-12-22";
export const EBAY_FREE_LISTINGS_PER_MONTH = 250;
export const EBAY_INSERTION_FEE_USD_CENTS = 35;

/**
 * On a listing eBay would charge more for than the seller has been told about: it waits. The
 * amount is read back (listingFeeAskedAbout) when the seller approves it again.
 */
export function listingFeeHoldMessage(usdCents: number): string {
  return `eBay に出すと、出品手数料が $${(usdCents / 100).toFixed(2)} かかる見込みのため、まだ出していません。eBay からお店の eBay アカウントに請求され、売れなくても返金されません。この金額でよければ、もう一度承認してください。`;
}

/** The fee, in US cents, a listing is waiting for the seller to accept. Null when it is not. */
export function listingFeeAskedAbout(lastError: string | null | undefined): number | null {
  const m = /^eBay に出すと、出品手数料が \$(\d+)\.(\d{2}) かかる見込み/.exec(lastError ?? "");
  return m ? Number(m[1]) * 100 + Number(m[2]) : null;
}

/** The notice shown before listing to eBay, when the plan lets a shop go past the free listings. */
export const EBAY_INSERTION_FEE_NOTICE =
  "eBay では、出品が月250件までは出品手数料が無料です。超えた分は1件 $0.35 (多くのカテゴリ)の出品手数料が、eBay からお店の eBay アカウントに請求されます(このサービスからの請求ではありません)。売れるまで出品している商品は毎月の更新ごとに1件と数えられ、売れなくても返金されません。";
