/**
 * eBay shows another price than the one this service sent last (decision 203): changed on eBay's
 * side, or by another tool. Nothing noticed: the profit guard judges the price on record here,
 * so a listing could go on selling at a loss.
 *
 * Only told. Which of the two prices is right is the seller's to say, and eBay is not written to.
 */
import { channelListings, syncErrors, type Database } from "@ai-ec/db";
import { recordRepeatedSyncError } from "@ai-ec/lambda-shared";
import { and, asc, eq, sql } from "drizzle-orm";

const PRICE_CHANGED = "ebay_price_changed";

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export const priceChangedMessage = (ebayUsdCents: number, sentUsdCents: number) =>
  `eBay の価格が ${usd(ebayUsdCents)} になっています。このサービスから送った価格は ${usd(sentUsdCents)} です。`;

/** Product id -> the difference already told, also when the seller closed the report. */
export type ToldPrices = Map<string, string>;

const key = (ebayUsdCents: unknown, sentUsdCents: unknown) => `${String(ebayUsdCents)}/${String(sentUsdCents)}`;

export async function toldPrices(db: Database, tenantId: string): Promise<ToldPrices> {
  const rows = await db
    .select({ productId: syncErrors.productId, payload: syncErrors.payload })
    .from(syncErrors)
    .where(and(...changeOf(tenantId)))
    .orderBy(asc(syncErrors.createdAt));
  const told: ToldPrices = new Map();
  for (const r of rows) {
    const p = r.payload as { ebayUsdCents?: number; sentUsdCents?: number } | null;
    if (r.productId) told.set(r.productId, key(p?.ebayUsdCents, p?.sentUsdCents));
  }
  return told;
}

/** `ebayUsdCents`: null when eBay's answer does not give one clear price; nothing is concluded then. */
export async function checkPrice(
  db: Database,
  tenantId: string,
  listing: { listingId: string; productId: string },
  ebayUsdCents: number | null,
  told: ToldPrices,
): Promise<void> {
  if (ebayUsdCents === null) return;
  // Read now, not with the page of listings: a new price may have been sent since then.
  const [now] = await db
    .select({ sent: channelListings.lastSyncedPriceUsdCents })
    .from(channelListings)
    .where(and(eq(channelListings.id, listing.listingId), eq(channelListings.tenantId, tenantId), eq(channelListings.status, "published")))
    .limit(1);
  const sent = now?.sent ?? null;
  // No price of this service's own is on that listing (one linked from eBay, for example).
  if (sent === null) return;
  if (sent === ebayUsdCents) {
    if (told.has(listing.productId)) await closePriceChange(db, tenantId, listing.productId);
    return;
  }
  // Once per difference: a seller who closed the report means to keep the price eBay has.
  if (told.get(listing.productId) === key(ebayUsdCents, sent)) return;
  await recordRepeatedSyncError(db, {
    tenantId,
    channel: "ebay",
    productId: listing.productId,
    errorCode: PRICE_CHANGED,
    errorMessage: priceChangedMessage(ebayUsdCents, sent),
    payload: { ebayUsdCents, sentUsdCents: sent },
  });
}

/** The two agree again, or the listing ended: closed, and marked so that a later change is told. */
export async function closePriceChange(db: Database, tenantId: string, productId: string): Promise<void> {
  await db
    .update(syncErrors)
    .set({ resolved: true, payload: { over: "true" } })
    .where(and(...changeOf(tenantId), eq(syncErrors.productId, productId)));
}

function changeOf(tenantId: string) {
  return [
    eq(syncErrors.tenantId, tenantId),
    eq(syncErrors.channel, "ebay"),
    eq(syncErrors.errorCode, PRICE_CHANGED),
    sql`coalesce(${syncErrors.payload} ->> 'over', '') <> 'true'`,
  ];
}
