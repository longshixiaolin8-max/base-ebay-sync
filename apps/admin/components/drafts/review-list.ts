import type { ListingHold } from "./ListingHoldsPanel";
import type { DraftListItem } from "./types";

/** Which product is open on the phone's review screen. A product can have both: a text waiting
 *  for approval, and a missing fact found when its BASE text changed. */
export interface OpenReview {
  kind: "draft" | "hold";
  productId: string;
}

export interface ReviewRow extends OpenReview {
  title: string;
  image: string | null;
  /** What the seller has to do, in a few words. */
  todo: string;
  tone: "warn" | "info";
}

/** One list of everything waiting for the seller: what can be approved first, then what needs an answer. */
export function reviewRows(drafts: readonly DraftListItem[], holds: readonly ListingHold[]): ReviewRow[] {
  return [
    ...drafts.map(
      (d): ReviewRow => ({
        kind: "draft",
        productId: d.productId,
        title: d.title,
        image: d.images[0] ?? null,
        todo: d.sourceMismatch ? "BASE の内容が変わりました" : "内容を見て承認",
        tone: d.sourceMismatch ? "warn" : "info",
      }),
    ),
    ...holds.map(
      (h): ReviewRow => ({
        kind: "hold",
        productId: h.productId,
        title: h.title,
        image: h.image ?? null,
        todo: h.missingAspects.length > 0 ? `${h.missingAspects.length}項目の入力が必要` : "商品情報の追記が必要",
        tone: "warn",
      }),
    ),
  ];
}

/** The open product is in the address, so the phone's back button returns to the list. */
export function openReviewFromSearch(search: string): OpenReview | null {
  const params = new URLSearchParams(search);
  const productId = params.get("id");
  if (!productId) return null;
  return { kind: params.get("kind") === "hold" ? "hold" : "draft", productId };
}

export function openReviewSearch(open: OpenReview): string {
  return `?${new URLSearchParams({ id: open.productId, ...(open.kind === "hold" ? { kind: "hold" } : {}) }).toString()}`;
}
