/**
 * V2 直接出品: the seller's new listings and where publishing has got to (see the
 * new_listings table). Every function is scoped to one tenant.
 *
 * Publishing is claimed atomically (claimNewListingForPublish), so a double tap or two open
 * tabs never run it twice at once; a claim left behind by a publish that was cut short is
 * taken over after PUBLISH_CLAIM_STALE_MS.
 */
import { newListingIdentifier } from "@ai-ec/core";
import { and, desc, eq, gte, inArray, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { v2TableReady } from "./v2-tables.js";
import { baseSku } from "./base-import.js";
import { channelListings, newListings, productMaster } from "./schema.js";

export type NewListingRow = typeof newListings.$inferSelect;
export type NewListingStatus = "draft" | "publishing" | "published" | "failed";

/** A publish that has not moved for this long was cut short; another may take it over. */
export const PUBLISH_CLAIM_STALE_MS = 2 * 60 * 1000;

/** Photos of a listing never published are removed after this long (storage stays small). */
export const NEW_LISTING_PHOTO_TTL_DAYS = 7;

export async function createNewListing(db: Database, tenantId: string): Promise<NewListingRow> {
  const [row] = await db.insert(newListings).values({ tenantId }).returning();
  return row!;
}

export async function getNewListing(db: Database, tenantId: string, id: string): Promise<NewListingRow | null> {
  const [row] = await db
    .select()
    .from(newListings)
    .where(and(eq(newListings.tenantId, tenantId), eq(newListings.id, id)))
    .limit(1);
  return row ?? null;
}

/** Unfinished listings first (to resume), then the latest published ones. */
export async function listNewListings(db: Database, tenantId: string, limit = 20): Promise<NewListingRow[]> {
  return db
    .select()
    .from(newListings)
    .where(eq(newListings.tenantId, tenantId))
    .orderBy(sql`(${newListings.status} = 'published')`, desc(newListings.updatedAt))
    .limit(limit);
}

export interface NewListingPatch {
  target?: string;
  titleJa?: string;
  descriptionJa?: string;
  conditionKey?: string | null;
  priceJpy?: number | null;
  stock?: number;
  costJpy?: number | null;
  photos?: string[];
  useTemplate?: boolean;
  /** Set only by the eBay questions on the listing screen, never by the form's own save. */
  ebayAspects?: Record<string, string>;
}

/**
 * Saves what the seller entered. Only a listing not yet sent to BASE can change: once the
 * BASE item exists, the product is edited on its own page instead. Returns null otherwise.
 */
export async function updateNewListing(db: Database, tenantId: string, id: string, patch: NewListingPatch): Promise<NewListingRow | null> {
  const [row] = await db
    .update(newListings)
    .set({ ...patch, updatedAt: new Date() })
    .where(
      and(
        eq(newListings.tenantId, tenantId),
        eq(newListings.id, id),
        inArray(newListings.status, ["draft", "failed"]),
        sql`${newListings.baseItemId} is null`,
      ),
    )
    .returning();
  return row ?? null;
}

/** Takes the listing for publishing, or null when it is published or being published right now. */
export async function claimNewListingForPublish(db: Pick<Database, "update">, tenantId: string, id: string, now = new Date()): Promise<NewListingRow | null> {
  const staleBefore = new Date(now.getTime() - PUBLISH_CLAIM_STALE_MS);
  const [row] = await db
    .update(newListings)
    .set({ status: "publishing", lastError: null, updatedAt: now })
    .where(
      and(
        eq(newListings.tenantId, tenantId),
        eq(newListings.id, id),
        or(inArray(newListings.status, ["draft", "failed"]), and(eq(newListings.status, "publishing"), lt(newListings.updatedAt, staleBefore))),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Product slots held by this tenant's listings on their way to becoming products (being
 * published, or already on BASE): the plan's product limit counts them before another listing
 * is sent, so two listings published at once cannot both take the last slot. Read inside the
 * quota lock (lockProductQuota).
 */
export async function countReservedListingSlots(db: Pick<Database, "select">, tenantId: string, exceptId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(newListings)
    .where(
      and(
        eq(newListings.tenantId, tenantId),
        ne(newListings.id, exceptId),
        sql`${newListings.productId} is null`,
        or(eq(newListings.status, "publishing"), isNotNull(newListings.baseItemId)),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Publishing stopped before the end for a reason that is not a failure (this request's
 * allowance of outside calls ran out): the listing waits, as a draft, to be continued at once.
 */
export async function pauseNewListing(db: Database, tenantId: string, id: string): Promise<void> {
  await db
    .update(newListings)
    .set({ status: "draft", updatedAt: new Date() })
    .where(and(eq(newListings.tenantId, tenantId), eq(newListings.id, id), eq(newListings.status, "publishing")));
}

/** Records one step of publishing as soon as it is done, and keeps the claim fresh. */
export async function recordNewListingProgress(
  db: Pick<Database, "update">,
  tenantId: string,
  id: string,
  progress: { baseItemId?: string; imagesAdded?: number; productId?: string; photos?: string[] },
): Promise<void> {
  await db
    .update(newListings)
    .set({ ...progress, updatedAt: new Date() })
    .where(and(eq(newListings.tenantId, tenantId), eq(newListings.id, id)));
}

export async function finishNewListing(
  db: Database,
  tenantId: string,
  id: string,
  outcome: { status: "published" } | { status: "failed"; error: string },
): Promise<void> {
  await db
    .update(newListings)
    .set({ status: outcome.status, lastError: outcome.status === "failed" ? outcome.error.slice(0, 500) : null, updatedAt: new Date() })
    .where(and(eq(newListings.tenantId, tenantId), eq(newListings.id, id)));
}

/** A listing can be thrown away until its BASE item or product exists. Returns its photos to remove, or null. */
export async function discardNewListing(db: Database, tenantId: string, id: string): Promise<string[] | null> {
  const [row] = await db
    .delete(newListings)
    .where(
      and(
        eq(newListings.tenantId, tenantId),
        eq(newListings.id, id),
        ne(newListings.status, "publishing"),
        sql`${newListings.baseItemId} is null`,
        // An eBay-only listing has its product from its first step: it is finished, not thrown away.
        sql`${newListings.productId} is null`,
      ),
    )
    .returning({ photos: newListings.photos });
  return row ? row.photos : null;
}

/** BASE items this tenant created from listings since `since` (BASE allows 1,000 new items a day). */
export async function countBaseItemsCreatedSince(db: Pick<Database, "select">, tenantId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(newListings)
    .where(and(eq(newListings.tenantId, tenantId), isNotNull(newListings.baseItemId), gte(newListings.createdAt, since)));
  return row?.n ?? 0;
}

/**
 * Photo folders the daily cleanup removes, across tenants: listings never sent to BASE and
 * untouched for NEW_LISTING_PHOTO_TTL_DAYS ("abandoned": the listing goes too), and published
 * listings whose photos are still stored because their removal failed ("published": only the
 * photos go). A listing whose BASE item exists but is unfinished is never included: it is
 * finished by publishing again, and needs its photos for that.
 */
export async function listListingPhotoCleanup(
  db: Pick<Database, "select" | "execute">,
  now = new Date(),
  limit = 100,
): Promise<Array<{ id: string; tenantId: string; kind: "abandoned" | "published" }>> {
  // Before migration 0039 there are no listings, so no photos to clean.
  if (!(await v2TableReady(db, "new_listings"))) return [];
  const cutoff = new Date(now.getTime() - NEW_LISTING_PHOTO_TTL_DAYS * 86_400_000);
  const rows = await db
    .select({ id: newListings.id, tenantId: newListings.tenantId, status: newListings.status })
    .from(newListings)
    .where(
      or(
        and(
          inArray(newListings.status, ["draft", "failed"]),
          sql`${newListings.baseItemId} is null`,
          sql`${newListings.productId} is null`,
          lt(newListings.updatedAt, cutoff),
        ),
        and(eq(newListings.status, "published"), sql`${newListings.photos} <> '[]'::jsonb`, lt(newListings.updatedAt, new Date(now.getTime() - 3_600_000))),
      ),
    )
    .limit(limit);
  return rows.map((r) => ({ id: r.id, tenantId: r.tenantId, kind: r.status === "published" ? "published" : "abandoned" }));
}

/** After the cleanup removed a listing's photos: an abandoned listing is deleted, a published one keeps its record. */
export async function settleListingPhotoCleanup(db: Database, row: { id: string; tenantId: string; kind: "abandoned" | "published" }): Promise<void> {
  const where = and(eq(newListings.tenantId, row.tenantId), eq(newListings.id, row.id));
  if (row.kind === "published") {
    await db.update(newListings).set({ photos: [] }).where(and(where, eq(newListings.status, "published")));
  } else {
    await db
      .delete(newListings)
      .where(and(where, inArray(newListings.status, ["draft", "failed"]), sql`${newListings.baseItemId} is null`, sql`${newListings.productId} is null`));
  }
}

/**
 * Of these BASE items, the ones the BASE import must leave alone, read inside its quota lock:
 * - items a listing from this app made or is making. Matched by BASE item id once the listing
 *   has it, and by the 商品コード the listing gave the item, which also covers the moment
 *   between BASE creating the item and the listing recording its id. An item a listing put on
 *   BASE for a product of this service's own (「BASE と eBay」 sent to each site directly) is
 *   that product's BASE listing, never a product of its own;
 * - items that became a product after the import read its list (a listing finished in
 *   between), and items that are another product's BASE listing. Importing any of them would
 *   make a second product of the same item.
 */
export async function baseItemsToLeaveAlone(
  db: Pick<Database, "select" | "execute">,
  tenantId: string,
  items: Array<{ externalId: string; identifier?: string }>,
): Promise<Set<string>> {
  if (items.length === 0) return new Set();
  // Before migration 0039 no listing from this app exists; the product check still runs.
  // Unfinished listings, and every listing that put an item on BASE: a finished old-style
  // listing's item is a BASE product anyway (the sku check below), a finished direct one's is
  // the BASE listing of a product of this service.
  const open = (await v2TableReady(db, "new_listings"))
    ? await db
        .select({ id: newListings.id, baseItemId: newListings.baseItemId })
        .from(newListings)
        .where(
          and(
            eq(newListings.tenantId, tenantId),
            or(sql`${newListings.productId} is null`, ne(newListings.status, "published"), isNotNull(newListings.baseItemId)),
          ),
        )
    : [];
  const openItemIds = new Set(open.map((l) => l.baseItemId).filter((id): id is string => id !== null));
  const openIdentifiers = new Set(open.map((l) => newListingIdentifier(l.id)));
  const products = await db
    .select({ sku: productMaster.sku })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), inArray(productMaster.sku, items.map((i) => baseSku(i.externalId)))));
  const productSkus = new Set(products.map((p) => p.sku));
  const listed = await db
    .select({ externalId: channelListings.externalId })
    .from(channelListings)
    .where(
      and(
        eq(channelListings.tenantId, tenantId),
        eq(channelListings.channel, "base"),
        inArray(
          channelListings.externalId,
          items.map((i) => i.externalId),
        ),
      ),
    );
  const listedIds = new Set(listed.map((l) => l.externalId));
  return new Set(
    items
      .filter(
        (i) =>
          openItemIds.has(i.externalId) ||
          (i.identifier !== undefined && openIdentifiers.has(i.identifier)) ||
          productSkus.has(baseSku(i.externalId)) ||
          listedIds.has(i.externalId),
      )
      .map((i) => i.externalId),
  );
}
