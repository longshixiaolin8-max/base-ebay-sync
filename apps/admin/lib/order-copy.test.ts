import { isValidOrderTransition, OrderStatus } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { orderActionNote, orderActions, shippedOnSiteNote, unknownFeeNote, validNextOrderStatuses } from "./order-copy";

describe("order-copy", () => {
  it("offers exactly the changes the server accepts", () => {
    for (const from of OrderStatus.options) {
      for (const to of OrderStatus.options) {
        expect([from, to, validNextOrderStatuses(from).includes(to)]).toEqual([from, to, isValidOrderTransition(from, to)]);
      }
    }
  });

  it("puts sending first for a new order, and the notes apart", () => {
    expect(orderActions("ORDER_RECEIVED")).toEqual({ main: ["SHIPPED", "CANCELLED"], optional: ["PAID", "ALLOCATED"] });
    expect(orderActions("ALLOCATED")).toEqual({ main: ["SHIPPED", "CANCELLED"], optional: [] });
    expect(orderActions("SHIPPED")).toEqual({ main: ["DELIVERED", "RETURN_REQUESTED"], optional: [] });
    expect(orderActions("REFUNDED")).toEqual({ main: [], optional: [] });
  });

  it("says before the press that a mail goes out, and what is left to do on the site", () => {
    const base = { channel: "base", buyerEmail: "buyer@example.com" };
    expect(orderActionNote("SHIPPED", base)).toContain("メールを送ります");
    expect(orderActionNote("SHIPPED", { ...base, buyerEmail: null })).not.toContain("メール");
    expect(orderActionNote("SHIPPED", { channel: "ebay", buyerEmail: null })).toBeNull();
    expect(orderActionNote("CANCELLED", { channel: "ebay", buyerEmail: null })).toContain("eBay の管理画面");
    expect(orderActionNote("REFUNDED", base)).toContain("購入者への返金は、BASE");
    expect(orderActionNote("DELIVERED", base)).toBeNull();
    expect(shippedOnSiteNote({ channel: "base", quantity: 3 })).toContain("自動で「発送済み」");
    expect(shippedOnSiteNote({ channel: "ebay", quantity: 1 })).toContain("自動で「発送済み」");
    // eBay calls three units sent when one is: never promised for those.
    expect(shippedOnSiteNote({ channel: "ebay", quantity: 3 })).not.toContain("自動");
  });
});

describe("a fee nobody knows", () => {
  const NOW = new Date("2026-12-27T00:00:00Z").getTime();
  const order = { channel: "ebay", status: "PAID" as const, ebayFeeUsdCents: null, paymentFeeUsdCents: null, ebayLineItemId: "li", profitFinalizedAt: null, placedAt: "2026-12-20T00:00:00Z" };

  it("is promised for an eBay order only while eBay is still asked", () => {
    expect(unknownFeeNote(order, NOW)).toContain("自動で入ります");
    expect(unknownFeeNote({ ...order, status: "SHIPPED" }, NOW)).toContain("自動で入ります");
    for (const other of [
      { status: "SHIPPED" as const, placedAt: "2026-12-10T00:00:00Z" },
      { placedAt: "2026-10-01T00:00:00Z" },
      { ebayLineItemId: null },
      { profitFinalizedAt: "2026-12-21T00:00:00Z" },
      { status: "RETURNED" as const },
    ]) {
      expect(unknownFeeNote({ ...order, ...other }, NOW), JSON.stringify(other)).toBe("eBay の手数料が分からないので、この利益からは引いていません。");
    }
  });

  it("is not promised for BASE, and nothing is said about a known fee, 0 included, or a cancelled order", () => {
    expect(unknownFeeNote({ ...order, channel: "base" }, NOW)).toBe("手数料が未入力なので、この利益からは引いていません。");
    expect(unknownFeeNote({ ...order, ebayFeeUsdCents: 0 }, NOW)).toBeNull();
    expect(unknownFeeNote({ ...order, paymentFeeUsdCents: 30 }, NOW)).toBeNull();
    expect(unknownFeeNote({ ...order, status: "CANCELLED" }, NOW)).toBeNull();
  });
});
