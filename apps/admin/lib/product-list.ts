import type { BadgeTone } from "@/components/ui/Badge";
import { ebayUpdateRefused } from "./channel-status";
import { ebayRefusalJa } from "./ebay-refusal-copy";

/** Where a product is in this service (product_master.status). */
export const PRODUCT_STATUS_LABEL: Record<string, string> = {
  draft: "英語の出品文がまだ",
  ai_generated: "英語の出品文あり",
  active: "公開中",
  sold_out: "売り切れ",
  archived: "アーカイブ",
};

/** What the 「eBay の状態」 filter offers. "none": not sent to eBay yet. */
export const EBAY_FILTER_LABEL: Record<string, string> = {
  none: "未出品",
  pending: "準備中",
  pending_approval: "確認待ち",
  published: "公開中",
  update_pending: "更新中",
  error: "直す必要あり",
  delisted: "終了",
};

const EBAY_TONE: Record<string, BadgeTone> = {
  pending: "warn",
  pending_approval: "warn",
  published: "ok",
  update_pending: "warn",
  error: "error",
};

/** One badge for where the product stands on eBay, and why when it was refused. */
export function ebayBadge(row: { ebayListingStatus: string | null; ebayListingError: string | null }): { label: string; tone: BadgeTone; why?: string } {
  const status = row.ebayListingStatus ?? "none";
  const why = row.ebayListingError?.trim() ? ebayRefusalJa(row.ebayListingError.trim()) : undefined;
  if (ebayUpdateRefused({ status, lastError: row.ebayListingError })) return { label: "公開中(変更が届いていません)", tone: "error", why };
  return { label: EBAY_FILTER_LABEL[status] ?? status, tone: EBAY_TONE[status] ?? "neutral", ...(status === "error" ? { why } : {}) };
}

/** The products chosen so far, whichever page each was on; `rows` is the page as just read. */
export function chosenProducts<T extends { id: string }>(chosen: ReadonlyMap<string, T>, rows: T[]): T[] {
  const now = new Map(rows.map((r) => [r.id, r]));
  return [...chosen.values()].map((r) => now.get(r.id) ?? r);
}
