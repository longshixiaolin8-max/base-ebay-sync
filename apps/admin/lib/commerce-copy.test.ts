import { describe, expect, it } from "vitest";
import { COMMERCE_TABS, commerceCsv, commerceTabRows, costMissingText, overallMargin, stockCost, yenText, type CommerceRow } from "./commerce-copy";

const row = (over: Partial<CommerceRow> = {}): CommerceRow => ({
  productId: "1", sku: "base-100000001", title: "見本のリング", images: [], channelStatus: { base: "published" },
  inventory: { onHand: 3, available: 3, safetyBuffer: 0, sellableByChannel: { base: 3 } },
  costJpy: 1000, currentEbayPriceUsdCents: null, revenueUsdCents: 0, netProfitUsdCents: 0, costMissingOrders: 0, profitMarginBasisPoints: null,
  daysUnsold: 10, staleLevel: "fresh", snsScript: null, ...over,
});
const inTab = (id: string, r: CommerceRow) => COMMERCE_TABS.find((t) => t.id === id)!.has(r);

describe("commerce page figures", () => {
  it("adds up the stock's cost, counting products without one instead of taking them as free", () => {
    expect(stockCost([row(), row({ costJpy: null }), row({ costJpy: 0 }), row({ inventory: null })])).toEqual({ yen: 3000, missing: 1 });
  });

  it("takes the margin of everything sold, not the average of the margins", () => {
    expect(overallMargin([row({ revenueUsdCents: 10_000, netProfitUsdCents: 5000 }), row({ revenueUsdCents: 30_000, netProfitUsdCents: 3000 })])).toBe(2000);
    expect(overallMargin([row()])).toBeNull();
  });

  it("puts a product that never sold in no profit group", () => {
    expect(inTab("lowmargin", row())).toBe(false);
    expect(inTab("lowmargin", row({ profitMarginBasisPoints: -200 }))).toBe(true);
    expect(inTab("lowmargin", row({ profitMarginBasisPoints: 1500 }))).toBe(false);
    expect(inTab("lowstock", row({ inventory: null }))).toBe(false);
  });

  it("puts the longest unsold first in its tab, and leaves the others in their order", () => {
    const rows = [row({ sku: "a", daysUnsold: 40, staleLevel: "stale_30" }), row({ sku: "b" }), row({ sku: "c", daysUnsold: 95, staleLevel: "stale_90" })];
    expect(commerceTabRows(rows, "unsold").map((r) => r.sku)).toEqual(["c", "a"]);
    expect(commerceTabRows(rows, "all").map((r) => r.sku)).toEqual(["a", "b", "c"]);
  });

  it("writes yen, plain words and safe cells into the CSV", () => {
    expect(yenText(-2000)).toBe("-¥2,000");
    const csv = commerceCsv([row({ title: '=1+1,"x"', revenueUsdCents: 6700, netProfitUsdCents: -670, profitMarginBasisPoints: -1000, channelStatus: { ebay: "pending_approval" } })], 0.0067);
    expect(csv.split("\n")[1]).toBe(`base-100000001,"'=1+1,""x""",なし,確認待ち(承認すると出品されます),3,10000,-1000,-10,10,0`);
  });

  it("says after a profit how many orders have no purchase cost", () => {
    expect(costMissingText(row({ costMissingOrders: 2 }))).toBe("2件は仕入れ値が未入力で、引いていません");
    expect(costMissingText(row({}))).toBeNull();
  });
});
