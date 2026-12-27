import { japanTimeText } from "../../lib/publish-schedule";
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
        todo: d.sourceMismatch ? "BASE の内容が変わりました" : d.publishAt ? `${japanTimeText(d.publishAt)} に出す予約` : "内容を見て承認",
        tone: d.sourceMismatch ? "warn" : "info",
      }),
    ),
    ...holds.map(
      (h): ReviewRow => ({
        kind: "hold",
        productId: h.productId,
        title: h.title,
        image: h.image ?? null,
        todo: h.live ? "販売中・変更が届いていません" : h.missingAspects.length > 0 ? `${h.missingAspects.length}項目の入力が必要` : "商品情報の追記が必要",
        tone: "warn",
      }),
    ),
  ];
}

/** Where the open product stands in the list (1 = first, 0 = no longer there), and the ones around it. */
export function neighbours(rows: readonly ReviewRow[], open: OpenReview): { position: number; previous: OpenReview | null; next: OpenReview | null } {
  const i = rows.findIndex((r) => r.kind === open.kind && r.productId === open.productId);
  const at = (n: number): OpenReview | null => (i >= 0 && rows[n] ? { kind: rows[n]!.kind, productId: rows[n]!.productId } : null);
  return { position: i + 1, previous: at(i - 1), next: at(i + 1) };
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
