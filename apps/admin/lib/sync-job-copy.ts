import type { BadgeTone } from "@/components/ui/Badge";

/**
 * What each sync_jobs.type is, for the seller: every type a real writer stores
 * (product-fetch's insertOutboxJob, packages/db's applySaleWithOutbox, admin-api's
 * order-tracking), not the SyncJobType enum, which lists some that nothing writes.
 */
const JOB_TYPE_LABEL: Record<string, string> = {
  ai_generate: "英語の出品文づくり",
  ebay_update: "eBay の出品の更新",
  shopify_update: "Shopify の出品の更新",
  channel_inventory_push: "在庫の数の連絡",
  ebay_tracking_upload: "追跡番号の連絡",
};

export function jobTypeText(type: string): string {
  return JOB_TYPE_LABEL[type] ?? "そのほかの作業";
}

/**
 * How far a job got. "completed" means handed over: writing the English text and updating the
 * listing go on in their own queue after that, so it must not read as finished.
 */
export function jobStatusText(job: { type: string; status: string }, ebayConnected: boolean): { label: string; tone: BadgeTone } {
  if (job.status === "failed") return { label: "できませんでした", tone: "error" };
  if (job.status === "completed") return { label: job.type === "ai_generate" ? "始めました" : "送りました", tone: "ok" };
  return { label: job.type === "ai_generate" && !ebayConnected ? "eBay をつなぐと始まります" : "順番待ち", tone: "neutral" };
}

/**
 * What happens next to a failed job. Everything is sent again by itself except a tracking number
 * eBay refused: that one needs the number put right.
 */
export function failedJobText(type: string): string {
  return type === "ebay_tracking_upload"
    ? "番号や配送会社が違っているときは、送り直しても通りません。「注文」で確かめて、直してください。"
    : "自動でもう一度試します。理由は「同期エラー」で確かめられます。";
}

/**
 * The site a job is for: sync_jobs has no column for it. A stock notice carries it in its
 * payload, writing English text is for no site yet. Null rather than a guess.
 */
export function jobChannel(type: string, payload: Record<string, unknown> | null | undefined): "base" | "ebay" | null {
  if (type === "ebay_update" || type === "ebay_tracking_upload") return "ebay";
  if (type === "channel_inventory_push") {
    const channel = payload?.otherChannel;
    return channel === "base" || channel === "ebay" ? channel : null;
  }
  return null;
}
