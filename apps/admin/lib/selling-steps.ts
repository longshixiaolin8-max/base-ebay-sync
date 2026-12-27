import { aspectWord } from "./aspect-label";
import type { CommerceRow } from "./commerce-copy";

/** eBay's own advice (help page 4166): up to 80 letters of title, photos from every angle, every item detail filled in. */
export const EBAY_LISTING_TIPS = "https://www.ebay.com/help/selling/listings/listing-tips/optimising-listings-best-match?id=4166";
const TITLE_MAX = 80;
/** Below these there is clearly room. This service's own lines, not eBay's. */
const TITLE_SHORT = 60;
const PHOTOS_FEW = 4;
const NAMES_SHOWN = 5;
const WORD_MAX = 30;
/** Answers that say nothing to someone searching. */
const NOT_A_WORD = /^(unknown|unbranded|yes|no|none|n\/?a|not applicable|does not apply|see description|[\d.,\s]+)$/i;

export interface ListingGap {
  id: "photos" | "title" | "details";
  what: string;
  why: string;
}

export interface SellingStep {
  id: ListingGap["id"] | "approve";
  what: string;
  why: string;
  /** Null when it is done outside this service. */
  link: { label: string; href: string } | null;
}

export function isEmptyDetail(value: string | null | undefined): boolean {
  return !value?.trim() || /^unknown$/i.test(value.trim());
}

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const names = (text: string, value: string) => wordsOf(value).every((w) => wordsOf(text).includes(w));

/** Facts already in the item details that the title does not name and has room for. */
export function wordsForTitle(title: string, details: Readonly<Record<string, string | null>>): string[] {
  const words = Object.values(details)
    .map((v) => v?.trim() ?? "")
    .filter((v) => v && v.length <= WORD_MAX && !NOT_A_WORD.test(v))
    .filter((v) => title.length + 1 + v.length <= TITLE_MAX)
    .filter((v) => !names(title, v));
  // "Sterling Silver" says "Silver" too: the same word twice wastes the title.
  return words.filter((v, i) => !words.some((o, j) => j !== i && names(o, v) && (!names(v, o) || j < i))).slice(0, NAMES_SHOWN);
}

/** What the listing lacks, in the order to do it. Nothing is guessed about the market, and none of it stops a listing. */
export function listingGaps(listing: {
  photos: number;
  /** Photos are added on BASE: the product page here only reorders and removes them. */
  onBase: boolean;
  /** Null when there is no English text, or nobody reads it. */
  english: { title: string; emptyDetails: readonly string[]; titleWords?: readonly string[] } | null;
}): ListingGap[] {
  const gaps: ListingGap[] = [];
  if (listing.photos < PHOTOS_FEW && listing.onBase) {
    const now = listing.photos === 0 ? "写真がありません。" : `写真は${listing.photos}枚です。`;
    gaps.push({ id: "photos", what: "写真を足す", why: `${now}いろいろな向きと、傷や汚れの写真があると、買い手が決めやすくなります。BASE の管理画面で足すと、このサービスが取り込みます。` });
  }
  if (!listing.english) return gaps;
  const { title, emptyDetails, titleWords = [] } = listing.english;
  if (title.length < TITLE_SHORT) {
    const add =
      titleWords.length > 0
        ? `詳細項目にあって、題名にまだ無い言葉: ${titleWords.join("、")}。`
        : "色・素材・大きさ・型番など、BASE に書いてあるものを足してください。";
    gaps.push({ id: "title", what: "英語の題名に言葉を足す", why: `いまは${title.length}文字で、${TITLE_MAX}文字まで使えます。買い手は題名の言葉で探します。${add}` });
  }
  if (emptyDetails.length > 0) {
    const shown = emptyDetails.slice(0, NAMES_SHOWN).map(aspectWord).join("、");
    gaps.push({
      id: "details",
      what: "商品の詳細を埋める",
      why: `空いているか「不明」になっています: ${shown}${emptyDetails.length > NAMES_SHOWN ? ` など${emptyDetails.length}項目` : ""}。買い手の絞り込みに使われるので、分かるものだけ入れてください。`,
    });
  }
  return gaps;
}

/** What the seller can do for a product that does not sell. */
export function sellingSteps(row: Pick<CommerceRow, "productId" | "images" | "channelStatus" | "english">): SellingStep[] {
  const ebay = row.channelStatus.ebay;
  const product = { label: "商品のページで直す", href: `/products/detail?id=${row.productId}` };
  const gaps = listingGaps({
    photos: row.images.length,
    onBase: row.channelStatus.base !== undefined,
    // The English text only matters where it is read: on eBay, or on its way there.
    english: ebay === "published" || ebay === "pending_approval" ? (row.english ?? null) : null,
  }).map((g): SellingStep => ({ ...g, link: g.id === "photos" ? null : product }));
  if (ebay !== "pending_approval") return gaps;
  return [
    { id: "approve", what: "eBay に出す", why: "英語の出品文はできていて、あなたの承認を待っています。", link: { label: "確認待ちを開く", href: `/drafts/?id=${row.productId}` } },
    ...gaps,
  ];
}
