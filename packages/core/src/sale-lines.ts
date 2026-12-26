import type { SaleEvent } from "./product.js";

/**
 * One sale per product of an order (decision 156). An order can hold the same product on more
 * than one line: engraved differently on BASE, or two purchases paid together on eBay. A sale is
 * known by its order and product, here and in the orders table, so a second line looked like the
 * first one read again: its stock was never taken, and the item stayed for sale on the other site.
 */
export function mergeSaleLines(sales: readonly SaleEvent[]): SaleEvent[] {
  const merged = new Map<string, SaleEvent>();
  sales.forEach((sale, i) => {
    // Listings without a SKU have no product id: nothing says that two of them are the same.
    const key = sale.externalProductId ? JSON.stringify([sale.channel, sale.externalOrderId, sale.externalProductId]) : `no-id:${i}`;
    const before = merged.get(key);
    merged.set(key, before ? addLine(before, sale) : sale);
  });
  return [...merged.values()];
}

function addLine(a: SaleEvent, b: SaleEvent): SaleEvent {
  // A total with one line's price missing would be wrong: unknown, as for a single line.
  const sum = (x: number | undefined, y: number | undefined) => (x === undefined || y === undefined ? undefined : x + y);
  const lines = [a, b].map((s) => (s.externalLineItemId ? joinLineItems(ebayLineItems(s.externalLineItemId, s.quantitySold)) : null));
  return {
    ...a,
    quantitySold: a.quantitySold + b.quantitySold,
    salePriceJpy: sum(a.salePriceJpy, b.salePriceJpy),
    salePriceUsdCents: sum(a.salePriceUsdCents, b.salePriceUsdCents),
    externalLineItemId: lines[0] && lines[1] ? `${lines[0]},${lines[1]}` : a.externalLineItemId,
  };
}

export interface EbayLineItemQuantity {
  lineItemId: string;
  quantity: number;
}

const joinLineItems = (lines: EbayLineItemQuantity[]) => lines.map((l) => `${l.lineItemId}*${l.quantity}`).join(",");

/**
 * The eBay line items behind a stored line item id. Usually just that id, for the order's whole
 * quantity; an order whose lines were added together holds "id*quantity,id*quantity".
 */
export function ebayLineItems(stored: string, quantity: number): EbayLineItemQuantity[] {
  if (!stored.includes("*")) return [{ lineItemId: stored, quantity }];
  return stored.split(",").map((part) => {
    const [lineItemId, count] = part.split("*");
    return { lineItemId: lineItemId!, quantity: Number(count) };
  });
}
