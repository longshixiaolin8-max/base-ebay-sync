/**
 * A BASE item becoming one of this service's products. Shared by the BASE import
 * (product-fetch) and by an item the seller lists on BASE from this app (V2 直接出品), so a
 * product is the same whichever way it arrived: product record, stock, the BASE listing row,
 * and (unless the seller chose BASE only) the job that drafts its eBay listing.
 */
import { contentHash, type ExternalProduct } from "@ai-ec/core";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { channelListings, inventoryMaster, jobs, productMaster, syncJobs } from "./schema.js";

type Tx = Pick<Database, "insert" | "select" | "update" | "execute">;

/** The content hash of a BASE item as product-fetch computes it: an unchanged item is skipped. */
export function baseItemContentHash(item: Pick<ExternalProduct, "title" | "descriptionHtml" | "priceJpy" | "images">): string {
  return contentHash({ title: item.title, descriptionHtml: item.descriptionHtml, priceJpy: item.priceJpy, images: item.images });
}

export function baseSku(externalId: string): string {
  return `base-${externalId}`;
}

/**
 * Serializes product creation for one tenant until the transaction ends, so the plan's product
 * limit is counted and used by one writer at a time (see product-fetch insertNewProducts).
 */
export async function lockProductQuota(tx: Pick<Database, "execute">, tenantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${tenantId} || ':product_quota')::bigint)`);
}

export interface ImportBaseItemOptions {
  /** Draft the eBay listing (the usual path). False for an item the seller wants on BASE only. */
  ebayDraft: boolean;
  /**
   * Queue the eBay draft job in this same transaction. The import instead leaves it in the
   * outbox for its own dispatcher (product-fetch dispatchPendingOutboxJobs).
   */
  queueNow?: boolean;
  costJpy?: number | null;
  /** Defaults to baseItemContentHash(item). */
  hash?: string;
}

/**
 * What BASE last said about an item that has a BASE listing here, kept in the listing's
 * last_error (its status stays "published": stock still goes to a hidden item). Shown to the
 * seller through baseListingState, never as text.
 */
export const BASE_HIDDEN = "hidden";
export const BASE_GONE = "gone";

/** BASE's own word on the items of one list page: shown, or hidden (非公開). Writes only what changed. */
export async function recordBaseVisibility(db: Pick<Database, "execute">, tenantId: string, items: Pick<ExternalProduct, "externalId" | "hidden">[]): Promise<void> {
  if (items.length === 0) return;
  const list = (hidden: boolean) => items.filter((i) => Boolean(i.hidden) === hidden).map((i) => i.externalId).join(",");
  await db.execute(sql`
    UPDATE channel_listings l SET last_error = v.said, updated_at = now()
    FROM (
      SELECT unnest(string_to_array(${list(false)}, ',')) AS id, NULL::text AS said
      UNION ALL SELECT unnest(string_to_array(${list(true)}, ',')), ${BASE_HIDDEN}
    ) v
    WHERE l.tenant_id = ${tenantId} AND l.channel = 'base' AND l.status = 'published'
      AND l.external_id = v.id AND l.last_error IS DISTINCT FROM v.said`);
}

/** BASE answered that it does not have the item (deleted there). Its listing coming back in the list undoes this. */
export async function recordGoneFromBase(db: Pick<Database, "execute">, tenantId: string, externalId: string): Promise<void> {
  await db.execute(sql`
    UPDATE channel_listings SET last_error = ${BASE_GONE}, updated_at = now()
    WHERE tenant_id = ${tenantId} AND channel = 'base' AND status = 'published' AND external_id = ${externalId}`);
}

/** BASE items this service lists that are not in the shop's whole list and not yet known to be gone. */
export async function baseItemsNotListed(db: Pick<Database, "execute">, tenantId: string, listed: ReadonlySet<string>, limit: number): Promise<string[]> {
  const rows = await db.execute<{ external_id: string }>(sql`
    SELECT external_id FROM channel_listings
    WHERE tenant_id = ${tenantId} AND channel = 'base' AND status = 'published' AND external_id IS NOT NULL
      AND external_id <> ALL (string_to_array(${[...listed].join(",")}, ',')) AND last_error IS DISTINCT FROM ${BASE_GONE}
    ORDER BY external_id LIMIT ${limit}`);
  return [...rows].map((r) => r.external_id);
}

/** Inserts the product and everything that comes with it. Call inside the quota transaction. */
export async function insertImportedBaseProduct(tx: Tx, tenantId: string, item: ExternalProduct, opts: ImportBaseItemOptions): Promise<string> {
  const [inserted] = await tx
    .insert(productMaster)
    .values({
      tenantId,
      sku: baseSku(item.externalId),
      sourceChannel: "base",
      title: item.title,
      descriptionJa: item.descriptionHtml,
      priceJpy: item.priceJpy,
      images: item.images,
      status: "draft",
      contentHash: opts.hash ?? baseItemContentHash(item),
      ...(opts.costJpy !== undefined && opts.costJpy !== null ? { costJpy: opts.costJpy, purchasedAt: new Date() } : {}),
    })
    .returning({ id: productMaster.id });
  const productId = inserted!.id;

  await tx.insert(inventoryMaster).values({
    tenantId,
    productId,
    quantity: item.quantity,
    version: 0,
    soldOut: item.quantity === 0,
    // Baseline the logical clock watermark to this first-seen BASE state, so the next poll's
    // applyBaseStockReport has something to compare against.
    lastBaseSeq: item.updatedAt,
  });
  await tx.insert(channelListings).values({
    tenantId,
    productId,
    channel: "base",
    externalId: item.externalId,
    status: "published",
    lastError: item.hidden ? BASE_HIDDEN : null,
    lastSyncedAt: new Date(),
  });

  if (opts.ebayDraft) await queueListingDraft(tx, tenantId, productId, opts.queueNow ?? false);
  return productId;
}

/**
 * The job that drafts a product's eBay listing (rules first, AI only for what rules cannot
 * fill). The outbox row doubles as the duplicate guard: one draft job per product, ever, so a
 * retried step never queues a second one. `queueNow` puts it on the queue in this same
 * transaction; otherwise the import's own dispatcher sends it.
 */
export async function queueListingDraft(tx: Tx, tenantId: string, productId: string, queueNow: boolean): Promise<void> {
  const payload = { type: "ai_generate", tenantId, productId };
  const [inserted] = await tx
    .insert(syncJobs)
    .values({
      tenantId,
      type: "ai_generate",
      idempotencyKey: `${tenantId}:ai-generate:${productId}`,
      productId,
      payload,
      status: queueNow ? "completed" : "pending",
    })
    .onConflictDoNothing({ target: [syncJobs.tenantId, syncJobs.idempotencyKey] })
    .returning({ id: syncJobs.id });
  if (queueNow && inserted) await tx.insert(jobs).values({ type: "ai_generate", payload });
}

export interface AppEbayProductFields {
  sku: string;
  title: string;
  /** The Japanese description, condition line included (the rules read the condition from it). */
  descriptionJa: string;
  priceJpy: number;
  quantity: number;
  costJpy: number | null;
  /** eBay item specifics the seller answered when listing (aspect name -> eBay value). */
  merchantAspects?: Record<string, string>;
}

/**
 * A product listed from this app on eBay alone (V2「eBay のみ」): its home is eBay, it has no
 * BASE item, and it starts with no photos (they are added one by one as eBay takes them, see
 * addAppProductImage). Its eBay draft is queued once every photo is on eBay. Call inside the
 * quota transaction.
 */
export async function insertAppEbayProduct(tx: Tx, tenantId: string, fields: AppEbayProductFields): Promise<string> {
  const [inserted] = await tx
    .insert(productMaster)
    .values({
      tenantId,
      sku: fields.sku,
      sourceChannel: "ebay",
      title: fields.title,
      descriptionJa: fields.descriptionJa,
      priceJpy: fields.priceJpy,
      images: [],
      status: "draft",
      contentHash: appProductContentHash({ ...fields, images: [] }),
      ...(fields.merchantAspects && Object.keys(fields.merchantAspects).length > 0 ? { merchantAspects: fields.merchantAspects } : {}),
      ...(fields.costJpy !== null ? { costJpy: fields.costJpy, purchasedAt: new Date() } : {}),
    })
    .returning({ id: productMaster.id });
  const productId = inserted!.id;
  await tx.insert(inventoryMaster).values({ tenantId, productId, quantity: fields.quantity, version: 0, soldOut: fields.quantity === 0 });
  return productId;
}

export function appProductContentHash(p: { title: string; descriptionJa: string; priceJpy: number; images: string[] }): string {
  return contentHash({ title: p.title, descriptionHtml: p.descriptionJa, priceJpy: p.priceJpy, images: p.images });
}

/**
 * Sets photo number `position` (0-based) of an app product. Written by position, so a step
 * repeated after a lost answer replaces the same photo instead of adding it twice.
 */
export async function setAppProductImage(tx: Tx, tenantId: string, productId: string, position: number, url: string): Promise<void> {
  const [row] = await tx
    .select({ images: productMaster.images })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!row) throw new Error(`product ${productId} not found`);
  const images = [...row.images.slice(0, position), url];
  await tx.update(productMaster).set({ images, updatedAt: new Date() }).where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)));
}

/** Every photo is on eBay: the product's content is final, and its eBay draft is queued. */
export async function finishAppEbayProduct(tx: Tx, tenantId: string, productId: string): Promise<void> {
  const [row] = await tx
    .select()
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!row) throw new Error(`product ${productId} not found`);
  const hash = appProductContentHash({ title: row.title, descriptionJa: row.descriptionJa, priceJpy: row.priceJpy, images: row.images });
  await tx.update(productMaster).set({ contentHash: hash, updatedAt: new Date() }).where(eq(productMaster.id, productId));
  await queueListingDraft(tx, tenantId, productId, true);
}

/**
 * A product of this service's own (「BASE と eBay」 sent to each site directly) going live on
 * BASE: its BASE item exists, hidden, with its photos. Under the product's stock row lock --
 * the same lock writeSoldElsewhereToBase and every sale wait on -- the stock BASE should show
 * is read, `show` writes it to BASE and shows the item, and the item becomes the product's
 * BASE listing. eBay sales before this moment are already in that number (their pending count
 * is cleared); sales after it reach BASE through the usual stock push. If `show` fails nothing
 * is recorded and the step can simply run again.
 */
export async function publishAppProductOnBase(
  db: Pick<Database, "transaction">,
  tenantId: string,
  productId: string,
  itemId: string,
  show: (quantity: number) => Promise<void>,
): Promise<{ quantity: number }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ quantity: inventoryMaster.quantity })
      .from(inventoryMaster)
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
      .for("update")
      .limit(1);
    if (!row) throw new Error(`inventory_master row missing for product ${productId}`);
    const { quantity } = row;
    await show(quantity);
    await tx
      .update(inventoryMaster)
      .set({ ebaySoldSinceBaseSync: 0, updatedAt: new Date() })
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)));
    const now = new Date();
    await tx
      .insert(channelListings)
      .values({ tenantId, productId, channel: "base", externalId: itemId, status: "published", lastSyncedAt: now, publishedAt: now })
      .onConflictDoUpdate({
        target: [channelListings.productId, channelListings.channel],
        set: { externalId: itemId, status: "published", lastError: null, lastSyncedAt: now, publishedAt: now, updatedAt: now },
      });
    return { quantity };
  });
}

/** Records why a product's BASE listing did not go live (shown per site; retried from the listing). */
export async function recordAppProductBaseFailure(
  db: Pick<Database, "insert">,
  tenantId: string,
  productId: string,
  message: string | null,
  status: "failed" | "waiting" = "failed",
): Promise<void> {
  const now = new Date();
  await db
    .insert(channelListings)
    .values({ tenantId, productId, channel: "base", status, lastError: message })
    .onConflictDoUpdate({
      target: [channelListings.productId, channelListings.channel],
      set: { status, lastError: message, updatedAt: now },
      where: sql`${channelListings.status} <> 'published'`,
    });
}
