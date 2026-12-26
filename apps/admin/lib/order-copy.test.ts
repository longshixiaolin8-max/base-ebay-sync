import { isValidOrderTransition, OrderStatus } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { orderActionNote, orderActions, shippedOnSiteNote, validNextOrderStatuses } from "./order-copy";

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
