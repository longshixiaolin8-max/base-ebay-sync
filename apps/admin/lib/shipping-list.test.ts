import { describe, expect, it } from "vitest";
import type { OrderRow } from "../components/orders/types";
import { dueText, type EbayToShip, parcelsOf, picksOf } from "./shipping-list";

const now = Date.parse("2026-12-27T00:00:00Z");
const order = (id: string, externalOrderId: string, over: Partial<OrderRow> = {}) =>
  ({ id, externalOrderId, channel: "ebay", status: "PAID", productId: `p-${id}`, quantity: 1, placedAt: "2026-12-26T00:00:00Z", product: { id: `p-${id}`, sku: `s-${id}`, title: `商品${id}`, images: [], costJpy: null }, shortage: null, ...over }) as OrderRow;
const ebay = (over: Partial<EbayToShip> = {}): EbayToShip => ({ shipBy: null, viaEbayPartner: false, cancelled: false, cancelRequested: false, unpaid: false, ...over });

describe("the shipping list", () => {
  it("puts one order in one parcel, and never mixes the two sites", () => {
    const parcels = parcelsOf([order("a", "1"), order("b", "1"), order("a", "1"), order("c", "1", { channel: "base" })], {});
    expect(parcels.map((p) => [p.key, p.lines.map((l) => l.id)])).toEqual([
      ["ebay:1", ["a", "b"]],
      ["base:1", ["c"]],
    ]);
  });

  it("puts eBay's day before the day of the order, and what must not go last", () => {
    const orders = [
      order("a", "1"),
      order("b", "2", { placedAt: "2026-12-20T00:00:00Z" }),
      order("c", "3", { channel: "base", placedAt: "2026-12-22T00:00:00Z" }),
      order("d", "4", { placedAt: "2026-12-01T00:00:00Z" }),
      order("e", "5", { placedAt: "2026-12-01T00:00:00Z", shortage: { missing: 1, waiting: [] } }),
    ];
    const parcels = parcelsOf(orders, { "1": ebay({ shipBy: "2026-12-27T07:59:59Z" }), "2": ebay({ shipBy: "2026-12-30T07:59:59Z" }), "3": ebay({ cancelled: true }), "4": ebay({ cancelRequested: true }) });
    expect(parcels.map((p) => p.externalOrderId)).toEqual(["3", "1", "2", "4", "5"]);
    expect(parcels.map((p) => p.stops.length)).toEqual([0, 0, 0, 1, 1]);
    expect(parcels.slice(0, 3).map((p) => dueText(p, now))).toEqual([
      { text: expect.stringContaining("3日以上"), tone: "error" },
      { text: expect.stringMatching(/12\/27.*16:59 までに発送/), tone: "warn" },
      { text: expect.stringMatching(/12\/30/), tone: "neutral" },
    ]);
    expect(dueText(parcels[1]!, Date.parse("2026-12-27T08:00:00Z")).tone).toBe("error");
  });

  it("puts a BASE order last once BASE says it was already sent", () => {
    const orders = [order("a", "1", { channel: "base", placedAt: "2026-12-01T00:00:00Z" }), order("b", "2")];
    const sent = { address: null, referenceId: null, viaEbayPartner: false, cancelled: false, cancelRequested: false, unpaid: false, base: { sent: true, notStarted: false, codTotalJpy: null, remark: null, deliveryDate: null, deliveryTimeZone: null, shippingMethods: [], items: [] } };
    expect(parcelsOf(orders, {}).map((p) => p.externalOrderId)).toEqual(["1", "2"]);
    const parcels = parcelsOf(orders, {}, { "1": sent, "2": sent }); // "2" is an eBay order: BASE's answer is not about it
    expect(parcels.map((p) => [p.externalOrderId, p.stops.length])).toEqual([["2", 0], ["1", 1]]);
  });

  it("says in one line which order to send when the same item sold on both sites", () => {
    const w = (id: string, channel: string) => ({ id, channel, externalOrderId: id, quantity: 1 });
    const twice = { shortage: { missing: 1, waiting: [w("a", "ebay"), w("c", "base")] }, productId: "p" };
    const parcels = parcelsOf([order("a", "1", twice), order("b", "1", twice), order("c", "2", { ...twice, channel: "base" })], {});
    expect(parcels.map((p) => p.stops)).toEqual([[expect.stringContaining("この eBay の注文を先に送り")], [expect.stringContaining("この BASE の注文を取り消して")]]);
  });

  it("does not say the address is missing when it was not asked for", () => {
    expect(parcelsOf([order("a", "1")], { "1": ebay() })[0]!.stops).toEqual([]);
  });

  it("counts each product once, without the parcels that must not go", () => {
    const orders = [order("a", "1", { productId: "p", quantity: 2 }), order("b", "2", { productId: "p" }), order("c", "3", { productId: "p" }), order("d", "4", { product: null })];
    expect(picksOf(parcelsOf(orders, { "3": ebay({ unpaid: true }) })).map((p) => [p.productId, p.quantity, p.title])).toEqual([
      ["p", 3, "商品a"],
      ["p-d", 1, "(商品が見つかりません)"],
    ]);
  });
});
