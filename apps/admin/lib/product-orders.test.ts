import { describe, expect, it } from "vitest";
import { productOrderLine } from "./product-orders";

const order = { id: "o1", channel: "ebay", externalOrderId: "12-34567-89012", status: "PAID" as const, quantity: 2, placedAt: "2026-12-05T01:00:00Z" };

describe("an order on the product's page", () => {
  it("is said in words, and opens that order", () => {
    expect(productOrderLine(order)).toEqual({ what: "12/5 eBay で 2点", status: "入金済み", href: "/orders/?q=12-34567-89012&from=2026-12-05&id=o1" });
  });
  it("is dated by the day in Japan, so that the list it opens has the order in it", () => {
    const line = productOrderLine({ ...order, channel: "base", placedAt: "2025-12-31T15:30:00Z" });
    expect(line.what).toBe("1/1 BASE で 2点");
    expect(line.href).toContain("from=2026-01-01");
  });
  it("keeps an order number with signs in it whole", () => {
    const { href } = productOrderLine({ ...order, externalOrderId: "A1:B&2 3" });
    expect(new URL(href, "http://x").searchParams.get("q")).toBe("A1:B&2 3");
  });
});
