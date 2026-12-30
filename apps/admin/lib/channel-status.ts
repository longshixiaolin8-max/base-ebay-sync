/**
 * Where a product stands on each site, in the seller's words: one line per site with a tone
 * (done / waiting / needs attention). Built from the product's channel listings only.
 */

import { ebayRefusalJa } from "./ebay-refusal-copy";

export interface ChannelListingLike {
  channel: string;
  status: string;
  lastError?: string | null;
}

export type ChannelTone = "ok" | "wait" | "bad";

export interface ChannelStatusView {
  site: string;
  label: string;
  tone: ChannelTone;
  /** Why it is waiting or failed, when the site or this service said. */
  detail: string | null;
}

const SITE: Record<string, string> = { base: "BASE", ebay: "eBay" };

const STATUS: Record<string, { label: string; tone: ChannelTone }> = {
  published: { label: "出品中", tone: "ok" },
  pending: { label: "準備中", tone: "wait" },
  publishing: { label: "出品中の処理をしています", tone: "wait" },
  pending_approval: { label: "確認待ち(承認すると出品されます)", tone: "wait" },
  publish_queued: { label: "出品の順番待ち", tone: "wait" },
  update_queued: { label: "更新の順番待ち", tone: "wait" },
  update_pending: { label: "更新中", tone: "wait" },
  retry_queued: { label: "再試行中", tone: "wait" },
  waiting: { label: "接続待ち", tone: "wait" },
  error: { label: "失敗(確認が必要です)", tone: "bad" },
  failed: { label: "失敗(続きから出品できます)", tone: "bad" },
  delisted: { label: "出品は終了しています", tone: "wait" },
};

/** On eBay and selling, but the last change did not get there. */
export function ebayUpdateRefused(l: { status: string | null; lastError?: string | null }): boolean {
  return l.status === "published" && Boolean(l.lastError?.trim());
}

export function channelStatusView(l: ChannelListingLike): ChannelStatusView {
  if (l.channel === "ebay" && ebayUpdateRefused(l)) {
    return { site: SITE.ebay!, label: "出品中(最後の変更は届いていません)", tone: "bad", detail: ebayRefusalJa(l.lastError!.trim()) };
  }
  if (l.channel === "base" && l.status === "published" && (l.lastError === "hidden" || l.lastError === "gone")) {
    return l.lastError === "gone"
      ? { site: SITE.base!, label: "BASE のお店に見つかりません", tone: "bad", detail: null }
      : { site: SITE.base!, label: "非公開(BASE のお店には出ていません)", tone: "wait", detail: null };
  }
  const known = STATUS[l.status];
  return {
    site: SITE[l.channel] ?? l.channel.toUpperCase(),
    label: known?.label ?? l.status,
    tone: known?.tone ?? "wait",
    detail: known?.tone === "ok" ? null : (l.lastError?.trim() ? ebayRefusalJa(l.lastError.trim()) : null),
  };
}

/** The reason the product is not on eBay after an approval; null while it is there or none was given. */
export function lastEbayRefusal(listings: (ChannelListingLike & { externalId?: string | null })[]): string | null {
  const ebay = listings.find((l) => l.channel === "ebay");
  if (!ebay || ebay.externalId || (ebay.status !== "error" && ebay.status !== "pending_approval")) return null;
  return channelStatusView(ebay).detail;
}

/** What the product page knows about eBay before eBay has a listing row for it. */
export interface EbayBeforeListing {
  /** The rules held the English draft for the seller: why, in Japanese. */
  hold?: { reasons: string[] } | null;
  /** An English draft exists and waits for approval. */
  hasDraft?: boolean;
  /** The English is from what BASE said before its last change. */
  outdated?: boolean;
}

/**
 * BASE first, then eBay, then any other site. A product with no eBay row yet still gets an
 * eBay line when its English draft is held for the seller or waits for approval, so the seller
 * sees why it is not on eBay instead of nothing.
 */
export function channelStatusList(listings: ChannelListingLike[], ebay: EbayBeforeListing = {}): ChannelStatusView[] {
  const order = (c: string) => (c === "base" ? 0 : c === "ebay" ? 1 : 2);
  const views = [...listings].sort((a, b) => order(a.channel) - order(b.channel)).map(channelStatusView);
  if (listings.some((l) => l.channel === "ebay")) {
    // On sale with the old text, and no new one is coming until the seller adds what is missing.
    if (!ebay.hold || !ebay.outdated) return views;
    const detail = `英語の文を作り直す情報が足りません: ${ebay.hold.reasons.join(" / ")}`;
    return views.map((v) => (v.site === "eBay" && v.tone === "ok" ? { ...v, label: "出品中(直した内容は届いていません)", tone: "bad", detail } : v));
  }
  const ebayView: ChannelStatusView | null = ebay.hold
    ? { site: "eBay", label: "確認が必要(英語の下書きを作れません)", tone: "bad", detail: ebay.hold.reasons.join(" / ") || null }
    : ebay.hasDraft
      ? { site: "eBay", label: "確認待ち(英語の下書きを承認すると出品されます)", tone: "wait", detail: null }
      : null;
  return ebayView ? [...views, ebayView] : views;
}

/**
 * Where a product came from, for the "元チャネル" line. A product made in this app is listed
 * from here to each site directly; it is stored with source "ebay" for the stock rules, which
 * must not show as "came from eBay".
 */
export function productOriginLabel(p: { sku: string; sourceChannel: string }): string {
  if (p.sku.startsWith("app-")) return "このサービス(BASE・eBay へ直接出品)";
  if (p.sourceChannel === "base") return "BASE";
  if (p.sourceChannel === "ebay") return "eBay";
  return p.sourceChannel;
}
