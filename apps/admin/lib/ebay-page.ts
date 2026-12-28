/** eBay sells it at another price than the one this service sent last (decision 203). */
export interface PriceChanged {
  ebayUsdCents: number;
  sentUsdCents: number;
}

/** Response of GET /admin/products/{id}/ebay-page. */
export type EbayPageInfo =
  | { linked: false }
  | {
      linked: true;
      sku: string;
      status: string;
      listingId: string | null;
      pageUrl: string | null;
      offerStatus: string | null;
      ebayImageCount: number;
      baseImageCount: number;
      photosMatchBase: boolean;
  /** Made on eBay by the seller and linked here: its photos are theirs (decision 215). */
  sellersOwn?: boolean;
      priceChanged?: PriceChanged | null;
      /** BASE photos the sync leaves off eBay (too small, or over eBay's 24). Absent from older servers. */
      skippedImageCount?: number;
      skippedImagesNote?: string | null;
    };

export interface EbayPageView {
  /** One plain sentence about where the listing stands on eBay. */
  state: string;
  /** About the photos, or null when there is nothing on eBay to compare. */
  photos: string | null;
  /** True when the photo line is worth the merchant's attention. */
  photosNeedAttention: boolean;
}

/** What the merchant sees, decided from eBay's own answer -- never from our own records. */
export function describeEbayPage(info: Extract<EbayPageInfo, { linked: true }>): EbayPageView {
  if (!info.pageUrl) {
    return {
      state:
        info.offerStatus === null
          ? "eBayにこの商品の出品が見つかりません（eBay側で削除された可能性があります）。"
          : "eBayにはまだ公開されていません。",
      photos: null,
      photosNeedAttention: false,
    };
  }
  const skipped = info.skippedImageCount ?? 0;
  if (info.photosMatchBase && skipped > 0) {
    return {
      state: "eBayで公開中です。",
      photos: `写真: BASE ${info.baseImageCount}枚のうち${info.ebayImageCount}枚を表示しています。${info.skippedImagesNote ?? ""}`.trim(),
      photosNeedAttention: true,
    };
  }
  if (info.photosMatchBase) {
    return { state: "eBayで公開中です。", photos: `写真: BASEと同じ${info.ebayImageCount}枚が表示されています。`, photosNeedAttention: false };
  }
  if (info.sellersOwn) {
    return { state: "eBayで公開中です。", photos: `写真: eBay ${info.ebayImageCount}枚。お店が eBay で入れた写真のままで、BASEの写真には置き換えません。`, photosNeedAttention: false };
  }
  if (info.ebayImageCount === 0) {
    return {
      state: "eBayで公開中です。",
      photos: `写真: eBayに写真がありません（BASEは${info.baseImageCount}枚）。BASEで写真・価格・在庫が変わると、BASEの写真が送られます。`,
      photosNeedAttention: true,
    };
  }
  return {
    state: "eBayで公開中です。",
    photos: `写真: eBay ${info.ebayImageCount}枚 / BASE ${info.baseImageCount}枚で、内容が異なります。BASEで写真・価格・在庫が変わると、eBayの写真はBASEの写真に置き換わります。`,
    photosNeedAttention: true,
  };
}
