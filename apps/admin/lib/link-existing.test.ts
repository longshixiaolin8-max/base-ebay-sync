import { describe, expect, it } from "vitest";
import { choicesFor, startingDecisions, type LinkableProduct, type UnmanagedListing } from "./link-existing";

const product = (id: string): LinkableProduct => ({ id, sku: `base-${id}`, title: id, descriptionJa: "", priceJpy: 1, image: null });
const listing = (externalId: string, suggestedProductId: string | null, sameNumber = false): UnmanagedListing => ({ externalId, title: externalId, descriptionHtml: "", images: [], suggestedProductId, sameNumber });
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

describe("choicesFor", () => {
  it("leaves out products chosen for another listing, not this one's own", () => {
    const decisions = { x: link("a"), y: link("b"), z: { action: "skip" as const } };
    expect(choicesFor("x", [product("c"), product("b"), product("a")], decisions).map((p) => p.id)).toEqual(["a", "c"]);
  });
});
