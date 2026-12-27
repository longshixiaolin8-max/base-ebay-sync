import type { BadgeTone } from "@/components/ui/Badge";

/** What this shop's work in the queue is, in the seller's words. */
const WORK: Record<string, string> = {
  ai_generate: "英語の出品文づくり",
  ebay_sync: "eBay への出品と更新",
  inventory_sync: "在庫の数の連絡",
};
export const workText = (type: string): string => WORK[type] ?? "そのほかの作業";

/** How the exchange with a site went. Without any there is nothing to call good. */
export function exchangeText(c: { score: number; successCount: number; failureCount: number; totalEventCount: number }): { label: string; tone: BadgeTone } {
  if (c.successCount + c.failureCount + c.totalEventCount === 0) return { label: "まだ記録なし", tone: "neutral" };
  if (c.score >= 80) return { label: "順調", tone: "ok" };
  if (c.score >= 50) return { label: "ときどき失敗", tone: "warn" };
  return { label: "失敗が多い", tone: "error" };
}
