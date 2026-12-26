import { describe, expect, it } from "vitest";
import { notOfferedAbove, siteListingPrice, type SiteListing } from "./ebay-site-listings";

const l = (itemId: string, sku: string | null = null): SiteListing => ({
  itemId,
  sku,
  title: "t",
  price: null,
  quantityAvailable: null,
  imageUrl: null,
  pageUrl: "u",
  maybeSame: null,
});

describe("eBay listings outside this service", () => {
  it("shows each once, and not the ones the page above offers to link", () => {
    // eBay's pages shift when a listing ends between two reads, so one can come twice.
    const pages = [
      { page: 1, pages: 2, listings: [l("1"), l("2", "hand-1")] },
      { page: 2, pages: 2, listings: [l("1"), l("3", "hand-2")] },
    ];
    expect(notOfferedAbove(pages, ["hand-1"]).map((x) => x.itemId)).toEqual(["1", "3"]);
  });

  it("says the price and stock only when eBay did", () => {
    expect(siteListingPrice({ price: { cents: 5999, currency: "USD" }, quantityAvailable: 2 })).toBe("$59.99・残り2点");
    expect(siteListingPrice({ price: { cents: 1100, currency: "GBP" }, quantityAvailable: null })).toBe("11.00 GBP");
    expect(siteListingPrice({ price: null, quantityAvailable: null })).toBe("");
  });
});
