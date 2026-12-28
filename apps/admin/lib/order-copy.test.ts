import { isValidOrderTransition, OrderStatus } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { dutyNotice, orderActionNote, orderActions, refundedOnEbayNote, shippedOnSiteNote, shortageNotice, unknownFeeNote, validNextOrderStatuses } from "./order-copy";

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
    expect(orderActions("SHIPPED")).toEqual({ main: ["DELIVERED", "RETURN_REQUESTED", "RETURNED"], optional: [] });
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

describe("the duty to pay before sending", () => {
  it("is asked about while the order is still to be sent, not after", () => {
    const order = { status: "PAID" as const, ddp: { status: "required" }, ddpConfirmedAt: null };
    expect(dutyNotice(order)).toBe("required");
    expect(dutyNotice({ ...order, ddp: { status: "unknown" } })).toBe("unknown");
    expect(dutyNotice({ ...order, ddp: { status: "not_required" } })).toBeNull();
    expect(dutyNotice({ ...order, ddpConfirmedAt: "2026-12-20T00:00:00Z" })).toBeNull();
    for (const status of ["SHIPPED", "DELIVERED", "CANCELLED", "RETURN_REQUESTED", "RETURNED", "REFUNDED"] as const) expect(dutyNotice({ ...order, status }), status).toBeNull();
  });
});

describe("more sold than there is", () => {
  const o = (id: string, channel: string) => ({ id, channel, externalOrderId: `${channel}-${id}`, quantity: 1 });
  const notice = (id: string, missing: number, ...waiting: Array<ReturnType<typeof o>>) => shortageNotice({ id, channel: waiting.find((w) => w.id === id)!.channel, shortage: { missing, waiting } });

  it("names the other order, how many are missing, and gives up the BASE one", () => {
    expect(notice("1", 1, o("1", "ebay"), o("2", "base"))).toBe("BASE の注文 base-2 と合わせて、在庫が1個足りません。用意できないときは、この eBay の注文を先に送り、BASE の注文を取り消してください(eBay で取り消すと、評価に響きます)。");
    expect(notice("2", 1, o("1", "ebay"), o("2", "base"))).toContain("eBay の注文を先に送り、この BASE の注文を取り消してください");
    expect(notice("1", 2, o("1", "ebay"), o("2", "base"), o("3", "base"), o("4", "base"))).toContain("BASE の注文 base-2、BASE の注文 base-3 など3件と合わせて、在庫が2個足りません。用意できないときは、この eBay の注文を先に送り、BASE の注文のどれかを取り消して");
  });

  it("does not tell the seller to cancel a BASE order when none is waiting", () => {
    for (const text of [notice("1", 1, o("1", "ebay")), notice("1", 1, o("1", "ebay"), o("2", "ebay"))]) {
      expect(text).toContain("取り消せる BASE の注文はありません");
      expect(text).not.toContain("BASE の注文を取り消して");
    }
    expect(notice("1", 1, o("1", "ebay"))).toContain("この注文を送る在庫が、1個足りません。");
  });

  it("does not speak of eBay when only BASE orders wait, nor of anything when nothing is missing", () => {
    expect(notice("1", 1, o("1", "base"))).toBe("この注文を送る在庫が、1個足りません。用意できないときは、この BASE の注文を取り消して返金してください。");
    expect(notice("1", 1, o("1", "base"), o("2", "base"))).toContain("BASE の注文のどれかを取り消して返金してください。");
    expect(shortageNotice({ id: "1", channel: "ebay", shortage: null })).toBeNull();
  });
});

describe("money given back on eBay before the item is back", () => {
  it("says what to press when it comes back, only while that can be pressed", () => {
    const order = { channel: "ebay", status: "SHIPPED" as const, returnAmountUsdCents: 2050 };
    expect(refundedOnEbayNote(order)).toMatch(/\$20\.50 .*「返品が戻ってきた」/);
    for (const other of [{ status: "RETURNED" as const }, { status: "REFUNDED" as const }, { status: "PAID" as const }, { channel: "base" }, { returnAmountUsdCents: null }, { returnAmountUsdCents: 0 }]) {
      expect(refundedOnEbayNote({ ...order, ...other }), JSON.stringify(other)).toBeNull();
    }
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
