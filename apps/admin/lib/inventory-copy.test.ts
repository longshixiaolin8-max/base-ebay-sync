import { describe, expect, it } from "vitest";
import { diffLabel, traceText } from "./inventory-copy";

describe("stock screen words", () => {
  it("says which way the numbers differ, down to one unit", () => {
    expect(diffLabel("attention", 1)).toBe("1 個多い");
    expect(diffLabel("attention", -2)).toBe("2 個少ない");
    expect(diffLabel("attention", null)).toBe("—");
    expect(diffLabel("normal", 0)).toBe("—");
  });

  it("puts a product's history into plain words", () => {
    const event = (detail: Record<string, unknown>) => traceText({ source: "inventory_event", summary: "raw", detail });
    expect(event({ channel: "ebay", eventType: "sale", quantityDelta: 1, applied: true })).toBe("eBay で 1 個売れました");
    expect(event({ channel: "base", eventType: "sale", quantityDelta: 1, applied: false, skippedReason: "covered_by_stock_report" })).toContain("引いていません");
    expect(event({ channel: "base", eventType: "base_stock_report", absoluteQuantity: 0, applied: true })).toBe("BASE の在庫は 0 個でした");
    expect(event({ channel: "base", eventType: "base_stock_report", absoluteQuantity: 4, applied: true, externalEventId: "seller-stock-edit" })).toBe("在庫を 4 個に変えました");
    expect(event({ channel: "base", eventType: "something_new" })).toBe("raw");
    expect(traceText({ source: "audit_log", summary: "system:worker: ai_listing_generated" })).toBe("英語の出品文を作りました");
    expect(traceText({ source: "audit_log", summary: "x: not_known_yet" })).toBe("x: not_known_yet");
    expect(traceText({ source: "sync_error", summary: "ebay inventory_drift: ebay reports quantity=2" })).toBe("在庫の数が合っていません");
    expect(traceText({ source: "sync_error", summary: "ebay brand_new_code: inventory_drift: x" })).toBe("ebay brand_new_code: inventory_drift: x");
  });
});
