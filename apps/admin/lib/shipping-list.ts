import type { OrderRow } from "../components/orders/types";
import { type OrderShipToData, shipToNotices } from "./order-ship-to";
import { doubleSaleNotice } from "./order-copy";
import { japanTimeText } from "./publish-schedule";

/** GET /admin/orders/ebay-to-ship, by order number; the address only when it was asked for. */
export type EbayToShip = Omit<OrderShipToData, "address" | "referenceId"> & Partial<Pick<OrderShipToData, "address" | "referenceId">> & { shipBy: string | null };

/** Everything of one order goes into one parcel. */
export interface Parcel {
  key: string;
  channel: string;
  externalOrderId: string;
  lines: OrderRow[];
  ebay: EbayToShip | null;
  /** A BASE order, once its address was asked for. */
  base: OrderShipToData | null;
  /** Reasons not to send it yet. */
  stops: string[];
  dueAt: number;
}

const HOUR = 60 * 60 * 1000;
/** Without a day from the site, an order is due this long after it was placed (as on the home page). */
const USUAL_MS = 3 * 24 * HOUR;

/** The parcels still to be sent, the most urgent first and those to look into last. */
export function parcelsOf(orders: OrderRow[], ebay: Record<string, EbayToShip>, base: Record<string, OrderShipToData> = {}): Parcel[] {
  const byKey = new Map<string, Parcel>();
  for (const o of orders) {
    const key = `${o.channel}:${o.externalOrderId}`;
    const found = byKey.get(key);
    if (found) {
      if (!found.lines.some((l) => l.id === o.id)) found.lines.push(o);
      continue;
    }
    const e = (o.channel === "ebay" && ebay[o.externalOrderId]) || null;
    const b = (o.channel === "base" && base[o.externalOrderId]) || null;
    const known = e ? { address: null, referenceId: null, ...e } : b;
    const stops = known ? shipToNotices(known).filter((n) => n.stop).map((n) => n.text) : [];
    byKey.set(key, { key, channel: o.channel, externalOrderId: o.externalOrderId, lines: [o], ebay: e, base: b, stops, dueAt: 0 });
  }
  const parcels = [...byKey.values()];
  for (const p of parcels) {
    const twice = p.lines.map(doubleSaleNotice).find((text) => text !== null);
    if (twice) p.stops.push(`在庫が足りないかもしれません。${twice}`);
    p.dueAt = p.ebay?.shipBy ? Date.parse(p.ebay.shipBy) : Math.min(...p.lines.map((l) => Date.parse(l.placedAt))) + USUAL_MS;
  }
  return parcels.sort((a, b) => Number(a.stops.length > 0) - Number(b.stops.length > 0) || a.dueAt - b.dueAt);
}

export function dueText(p: Parcel, now: number): { text: string; tone: "error" | "warn" | "neutral" } {
  const left = p.dueAt - now;
  if (!p.ebay?.shipBy) {
    const placed = `${japanTimeText(p.lines[0]!.placedAt)} の注文`;
    return left < 0 ? { text: `${placed}（3日以上たっています）`, tone: "error" } : { text: placed, tone: "neutral" };
  }
  const by = japanTimeText(p.ebay.shipBy);
  if (left < 0) return { text: `発送の期限 ${by} を過ぎています`, tone: "error" };
  return { text: `${by} までに発送`, tone: left < 24 * HOUR ? "warn" : "neutral" };
}

export interface PickItem {
  productId: string;
  title: string;
  sku: string | null;
  image: string | null;
  quantity: number;
}

/** What to take from the shelf for every parcel that can go, each product once. */
export function picksOf(parcels: Parcel[]): PickItem[] {
  const out = new Map<string, PickItem>();
  for (const l of parcels.filter((p) => p.stops.length === 0).flatMap((p) => p.lines)) {
    const found = out.get(l.productId);
    if (found) found.quantity += l.quantity;
    else out.set(l.productId, { productId: l.productId, title: l.product?.title ?? "(商品が見つかりません)", sku: l.product?.sku ?? null, image: l.product?.images[0] ?? null, quantity: l.quantity });
  }
  return [...out.values()];
}
