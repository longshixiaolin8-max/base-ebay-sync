/**
 * Where a product stands on each site, in the seller's words: one line per site with a tone
 * (done / waiting / needs attention). Built from the product's channel listings only.
 */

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
  delisted: { label: "出品を取り下げました", tone: "wait" },
};

export function channelStatusView(l: ChannelListingLike): ChannelStatusView {
  const known = STATUS[l.status];
  return {
    site: SITE[l.channel] ?? l.channel.toUpperCase(),
    label: known?.label ?? l.status,
    tone: known?.tone ?? "wait",
    detail: known?.tone === "ok" ? null : (l.lastError?.trim() || null),
  };
}

/** BASE first, then eBay, then any other site. */
export function channelStatusList(listings: ChannelListingLike[]): ChannelStatusView[] {
  const order = (c: string) => (c === "base" ? 0 : c === "ebay" ? 1 : 2);
  return [...listings].sort((a, b) => order(a.channel) - order(b.channel)).map(channelStatusView);
}
