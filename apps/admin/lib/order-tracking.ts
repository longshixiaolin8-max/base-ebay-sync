import { EBAY_CARRIERS, toEbayTrackingNumber } from "@ai-ec/core/ebay-tracking";

export type TrackingSyncStatus = "synced" | "skipped" | "failed" | "retrying";

export const EBAY_CARRIER_OPTIONS = EBAY_CARRIERS;

/** Why the tracking fields of an eBay order cannot be sent yet; null when they can (or are both empty). */
export function trackingProblem(trackingNumber: string, carrier: string): string | null {
  const typed = trackingNumber.trim() !== "";
  if (!typed && !carrier) return null;
  if (!typed) return "追跡番号も入れてください。";
  if (!toEbayTrackingNumber(trackingNumber)) return "追跡番号は英数字で入れてください。";
  if (!carrier) return "運送会社も選んでください。";
  return null;
}

/** The number as eBay gets it, when that differs from what was typed. */
export function trackingSentAs(trackingNumber: string): string | null {
  const sent = toEbayTrackingNumber(trackingNumber);
  return sent && sent !== trackingNumber.trim() ? `eBay には ${sent} と送ります(記号と空白は使えないため)。` : null;
}

export function trackingResultText(status: TrackingSyncStatus | undefined): { text: string; ok: boolean } {
  switch (status) {
    case "synced":
      return { text: "追跡番号を eBay に送りました。", ok: true };
    case "retrying":
      return { text: "eBay にまだ届いていません。自動でもう一度送るので、そのままで大丈夫です。", ok: true };
    case "failed":
      return { text: "eBay が追跡番号を受け付けませんでした。注文の「追跡番号」で、番号と運送会社を確かめて送り直してください。", ok: false };
    default:
      return { text: "この注文には、ここから送れません。eBay の画面で追跡番号を入れてください。", ok: false };
  }
}

/** A shipped eBay order whose tracking number eBay does not have: the seller can add or correct it. */
export function canSendTracking(order: { channel: string; status: string; ebayTrackingSyncedAt: string | null }): boolean {
  return order.channel === "ebay" && (order.status === "SHIPPED" || order.status === "DELIVERED") && !order.ebayTrackingSyncedAt;
}
