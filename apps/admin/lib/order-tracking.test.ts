import { describe, expect, it } from "vitest";
import { canSendTracking, trackingProblem, trackingResultText, trackingSentAs } from "./order-tracking";

describe("tracking number of an eBay order", () => {
  it("needs both the number and the carrier, or neither", () => {
    expect(trackingProblem("", "")).toBeNull();
    expect(trackingProblem("EN123456789JP", "JapanPost")).toBeNull();
    expect(trackingProblem("EN123456789JP", "")).toContain("運送会社");
    expect(trackingProblem(" ", "JapanPost")).toContain("追跡番号");
    expect(trackingProblem("なし", "JapanPost")).toContain("英数字");
  });

  it("says how the number is sent only when it changes", () => {
    expect(trackingSentAs("1234-5678-9012")).toContain("123456789012");
    expect(trackingSentAs("EN123456789JP")).toBeNull();
    expect(trackingSentAs("")).toBeNull();
  });

  it("is offered for shipped eBay orders eBay has no number for", () => {
    const order = { channel: "ebay", status: "SHIPPED", ebayTrackingSyncedAt: null };
    expect(canSendTracking(order)).toBe(true);
    expect(canSendTracking({ ...order, status: "DELIVERED" })).toBe(true);
    expect(canSendTracking({ ...order, status: "ALLOCATED" })).toBe(false);
    expect(canSendTracking({ ...order, channel: "base" })).toBe(false);
    expect(canSendTracking({ ...order, ebayTrackingSyncedAt: "2026-12-26T00:00:00Z" })).toBe(false);
  });

  it("only asks the seller to act when eBay refused", () => {
    expect(trackingResultText("synced").ok).toBe(true);
    expect(trackingResultText("retrying").text).toContain("自動で");
    expect(trackingResultText("failed")).toMatchObject({ ok: false });
    expect(trackingResultText("skipped").text).toContain("eBay の画面");
  });
});
