import { aspectWord } from "./aspect-label";
import type { CommerceRow } from "./commerce-copy";

/** eBay's own advice (help page 4166): up to 80 letters of title, photos from every angle, every item detail filled in. */
export const EBAY_LISTING_TIPS = "https://www.ebay.com/help/selling/listings/listing-tips/optimising-listings-best-match?id=4166";
const TITLE_MAX = 80;
/** Below these there is clearly room. This page's own lines, not eBay's. */
const TITLE_SHORT = 60;
const PHOTOS_FEW = 4;
const DETAILS_SHOWN = 5;

export interface SellingStep {
  id: "approve" | "photos" | "title" | "details";
  what: string;
  why: string;
  /** Null when it is done outside this service. */
  link: { label: string; href: string } | null;
}

/** What the seller can do for a product that does not sell, from what the listing lacks. Nothing is guessed about the market. */
export function sellingSteps(row: Pick<CommerceRow, "productId" | "images" | "channelStatus" | "english">): SellingStep[] {
  const product = { label: "商品のページで直す", href: `/products/detail?id=${row.productId}` };
  const steps: SellingStep[] = [];
  const ebay = row.channelStatus.ebay;
  if (ebay === "pending_approval") {
    steps.push({ id: "approve", what: "eBay に出す", why: "英語の出品文はできていて、あなたの承認を待っています。", link: { label: "確認待ちを開く", href: `/drafts/?id=${row.productId}` } });
  }
  // Photos are added on BASE: the product page here only reorders and removes them.
  if (row.images.length < PHOTOS_FEW && row.channelStatus.base !== undefined) {
    const now = row.images.length === 0 ? "写真がありません。" : `写真は${row.images.length}枚です。`;
    steps.push({ id: "photos", what: "写真を足す", why: `${now}いろいろな向きと、傷や汚れの写真があると、買い手が決めやすくなります。BASE の管理画面で足すと、このサービスが取り込みます。`, link: null });
  }
  // The English text only matters where it is read: on eBay, or on its way there.
  if (row.english && (ebay === "published" || ebay === "pending_approval")) {
    const length = row.english.title.length;
    if (length < TITLE_SHORT) {
      steps.push({
        id: "title",
        what: "英語の題名に言葉を足す",
        why: `いまは${length}文字で、${TITLE_MAX}文字まで使えます。買い手は題名の言葉で探します。色・素材・大きさ・型番など、BASE に書いてあるものを足してください。`,
        link: product,
      });
    }
    const empty = row.english.emptyDetails;
    if (empty.length > 0) {
      const names = empty.slice(0, DETAILS_SHOWN).map(aspectWord).join("、");
      steps.push({
        id: "details",
        what: "商品の詳細を埋める",
        why: `空いているか「不明」になっています: ${names}${empty.length > DETAILS_SHOWN ? ` など${empty.length}項目` : ""}。買い手の絞り込みに使われるので、分かるものだけ入れてください。`,
        link: product,
      });
    }
  }
  return steps;
}
