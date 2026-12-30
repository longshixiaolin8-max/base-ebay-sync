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

/** What the 「BASE の状態」 filter offers, from what BASE last told this service. "none": no item on BASE. */
export const BASE_FILTER_LABEL: Record<string, string> = {
  published: "公開中",
  hidden: "非公開",
  none: "未出品",
  waiting: "接続待ち",
  failed: "出品できませんでした",
  gone: "見つかりません",
};

const BASE_TONE: Record<string, BadgeTone> = { published: "ok", waiting: "warn", failed: "error", gone: "error" };

/** One badge for where the product stands on BASE. */
export function baseBadge(state: string | null): { label: string; tone: BadgeTone } {
  const key = state ?? "none";
  return { label: BASE_FILTER_LABEL[key] ?? "準備中", tone: key in BASE_FILTER_LABEL ? (BASE_TONE[key] ?? "neutral") : "warn" };
}

/** The same, for a listing row as the product pages read it: what BASE said is kept beside its status. */
export function baseStateOf(listing: { status: string; lastError?: string | null } | undefined): string | null {
  if (!listing) return null;
  return listing.status === "published" && (listing.lastError === "hidden" || listing.lastError === "gone") ? listing.lastError : listing.status;
}

/**
 * Said above the list when what it shows of BASE can be old. One failed read is tried again 15
 * minutes later and is not worth a word, so it is said from the second on. Null: up to date.
 */
export function oldBaseStateJa(base: { connected: boolean; unreadSince: string | null } | undefined, products: { baseListingState: string | null }[], now = Date.now()): string | null {
  if (!base || !products.some((p) => p.baseListingState !== null)) return null;
  if (!base.connected) return "BASE とつながっていません。「BASE の状態」は、つながっていたときの内容です。";
  const since = base.unreadSince ? Date.parse(base.unreadSince) : NaN;
  if (!(now - since >= 20 * 60_000)) return null;
  const minutes = Math.floor((now - since) / 60_000);
  const ago = minutes < 60 ? `${minutes}分` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)}時間` : `${Math.floor(minutes / 1440)}日`;
  return `${ago}前から BASE を読み込めていません。「BASE の状態」は、それより前の内容です。`;
}

export interface CatalogViews {
  both: number;
  base_only: number;
  ebay_only: number;
  nowhere: number;
  sold_out: number;
  attention: number;
  gone: number;
}

/** The tabs above the list, each with how many products it holds. The first four always show; the rest while they hold something or are open. */
export function productTabs(total: number, views: CatalogViews, active: string): { id: string; label: string; count: number }[] {
  const tab = (id: keyof CatalogViews, label: string) => ({ id: id as string, label, count: views[id] });
  return [
    { id: "", label: "すべて", count: total },
    tab("both", "両方で公開中"),
    tab("base_only", "BASE だけ"),
    tab("ebay_only", "eBay だけ"),
    ...[tab("nowhere", "どちらにも出ていない"), tab("sold_out", "売り切れ"), tab("attention", "直す必要あり"), tab("gone", "BASE に見つからない")].filter((t) => t.count > 0 || t.id === active),
  ];
}

/** What an empty list says, so a tab with nothing in it is not taken for a failure. */
export function emptyListJa(tab: string, narrowed: boolean): string {
  if (narrowed) return "該当する商品がありません。";
  if (tab === "both") return "BASE と eBay の両方で公開中の商品は、まだありません。";
  if (tab === "ebay_only") return "eBay だけで公開中の商品はありません。";
  if (tab === "base_only") return "BASE だけで公開中の商品はありません。";
  return "該当する商品がありません。";
}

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
