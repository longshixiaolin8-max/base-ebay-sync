import { describe, expect, it } from "vitest";
import { afterLinking, choicesFor, startingDecisions, stockAfterLinkText, stockPlan, type LinkableProduct, type UnmanagedListing } from "./link-existing";

const product = (id: string): LinkableProduct => ({ id, sku: `base-${id}`, title: id, descriptionJa: "", priceJpy: 1, image: null, ebayStock: 1 });
const listing = (externalId: string, suggestedProductId: string | null, sameNumber = false): UnmanagedListing => ({ externalId, title: externalId, descriptionHtml: "", images: [], quantity: 1, suggestedProductId, sameNumber });
const link = (productId: string) => ({ action: "link" as const, productId });

describe("startingDecisions", () => {
  it("chooses the same number, and leaves a guess from the name to the seller", () => {
    expect(startingDecisions([listing("x", "a", true), listing("y", "b")], [product("a"), product("b")], {})).toEqual({ x: link("a") });
  });

  it("keeps what the seller chose before, unless the listing or the product is gone", () => {
    const saved = { x: link("b"), y: { action: "skip" as const }, z: link("a"), w: link("sold") };
    expect(startingDecisions([listing("x", "a", true), listing("y", null), listing("w", null)], [product("a"), product("b")], saved)).toEqual({ x: link("b"), y: { action: "skip" } });
  });

  it("never gives one product to two listings, the seller's own choice first", () => {
    expect(startingDecisions([listing("x", "a", true), listing("y", "b")], [product("a"), product("b")], { y: link("a") })).toEqual({ y: link("a") });
  });
});

describe("the stock of a joined listing", () => {
  it("says beforehand when eBay's number goes down, and that it never goes up", () => {
    expect(stockPlan(3, 1)).toBe("eBay の在庫を 3個から 1個に減らします");
    expect(stockPlan(3, 0)).toContain("買えなくなります");
    expect(stockPlan(0, 2)).toContain("0個のまま");
    expect(stockPlan(1, 1)).toContain("どちらも");
    expect(stockPlan(1, null)).toBeNull();
  });

  it("speaks up afterwards only when the seller has something to do", () => {
    expect(stockAfterLinkText("x", { status: "lowered", live: 3, expected: 1 })).toBeNull();
    expect(stockAfterLinkText("x", { status: "same", live: 1, expected: 1 })).toBeNull();
    expect(stockAfterLinkText("x", undefined)).toBeNull();
    expect(stockAfterLinkText("x", { status: "ebay_has_fewer", live: 0, expected: 2 })).toContain("BASE の在庫を減らして");
    expect(stockAfterLinkText("x", { status: "failed" })).toContain("確かめられませんでした");
  });
});

describe("choicesFor", () => {
  it("leaves out products chosen for another listing, not this one's own", () => {
    const decisions = { x: link("a"), y: link("b"), z: { action: "skip" as const } };
    expect(choicesFor("x", [product("c"), product("b"), product("a")], decisions).map((p) => p.id)).toEqual(["a", "c"]);
  });
});

describe("afterLinking", () => {
  it("leaves the listings not joined, and the products no joined listing took", () => {
    const found = { unmanagedListings: [listing("x", "a"), listing("y", "b"), listing("z", null)], products: [product("a"), product("b"), product("c")] };
    const decisions = { x: link("c"), y: link("b"), z: { action: "skip" as const } };
    // y was refused: its product is still free.
    const left = afterLinking(found, decisions, new Set(["x"]));
    expect(left.unmanagedListings.map((l) => l.externalId)).toEqual(["y", "z"]);
    expect(left.products.map((p) => p.id)).toEqual(["a", "b"]);
    expect(afterLinking(found, decisions, new Set())).toEqual(found);
  });
});
