import { describe, expect, it } from "vitest";
import type { SaleEvent } from "./product.js";
import { ebayLineItems, mergeSaleLines } from "./sale-lines.js";

const at = new Date("2026-12-26T00:00:00Z");
const line = (p: Partial<SaleEvent>): SaleEvent => ({ channel: "ebay", externalProductId: "app-1", externalOrderId: "E-1", quantitySold: 1, occurredAt: at, ...p });

describe("mergeSaleLines", () => {
  it("adds up quantity and price, and keeps both eBay line items for the parcel", () => {
    const [merged, ...rest] = mergeSaleLines([
      line({ externalLineItemId: "101", salePriceUsdCents: 2000, shipToCountryCode: "US" }),
      line({ externalLineItemId: "102", quantitySold: 2, salePriceUsdCents: 4000 }),
    ]);
    expect(rest).toEqual([]);
    expect(merged).toMatchObject({ quantitySold: 3, salePriceUsdCents: 6000, shipToCountryCode: "US" });
    expect(ebayLineItems(merged!.externalLineItemId!, merged!.quantitySold)).toEqual([{ lineItemId: "101", quantity: 1 }, { lineItemId: "102", quantity: 2 }]);
    const three = mergeSaleLines(["1", "2", "3"].map((id) => line({ externalLineItemId: id })))[0]!;
    expect(ebayLineItems(three.externalLineItemId!, 3).map((l) => l.lineItemId)).toEqual(["1", "2", "3"]);
  });

  it("does not make up a total when one line has no price", () => {
    expect(mergeSaleLines([line({ salePriceUsdCents: 2000 }), line({})])[0]).toMatchObject({ quantitySold: 2, salePriceUsdCents: undefined });
    expect(mergeSaleLines([line({}), line({ salePriceUsdCents: 2000 }), line({ salePriceUsdCents: 1 })])[0]!.salePriceUsdCents).toBeUndefined();
  });

  it("leaves other orders, other products and listings without a SKU apart, and a single line as it is", () => {
    const sales = [line({}), line({ externalOrderId: "E-2" }), line({ externalProductId: "app-2" }), line({ externalProductId: undefined, title: "A" }), line({ externalProductId: undefined, title: "B" })] as SaleEvent[];
    expect(mergeSaleLines(sales)).toEqual(sales);
    expect(ebayLineItems("101", 4)).toEqual([{ lineItemId: "101", quantity: 4 }]);
  });
});
