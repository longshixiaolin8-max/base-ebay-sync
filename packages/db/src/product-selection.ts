import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { channelListings, inventoryEvents, inventoryMaster, jobs, orders, productCandidates, productMaster, tenants } from "./schema.js";
import { searchCondition } from "./search.js";
import { countManagedProducts } from "./usage.js";

/**
 * V17 無料20商品の選択: which BASE products use the plan's product slots.
 *
 * - Products BASE lists but that are not imported (no slot, or not picked) are kept as
 *   candidates from the list response alone (no extra BASE calls).
 * - Selection mode (opt-in) imports only picked (pinned) candidates; without it, pinned
 *   ones simply go first and the rest keep the old first-listed order.
 * - A product can be taken back out ("取り込みを外す") only while it has never been
 *   listed or sold anywhere through this platform -- so the plan limit cannot be used to
 *   rotate live marketplace listings, and nothing that could oversell is dropped.
 */

export interface CandidateInput {
  sku: string;
  externalId: string;
  title: string;
  priceJpy: number;
  imageUrl: string | null;
  quantity: number;
}

export interface ImportSelection {
  /** True when only pinned candidates may be imported. */
  selective: boolean;
  pinned: Set<string>;
}

export async function getImportSelection(db: Pick<Database, "select">, tenantId: string): Promise<ImportSelection> {
  const [[tenant], pinnedRows] = await Promise.all([
    db.select({ mode: tenants.productSelectionMode }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    db
      .select({ sku: productCandidates.sku })
      .from(productCandidates)
      .where(and(eq(productCandidates.tenantId, tenantId), isNotNull(productCandidates.pinnedAt))),
  ]);
  const pinned = new Set(pinnedRows.map((r) => r.sku));
  return { selective: tenant?.mode === true || pinned.size > 0, pinned };
}

export async function recordProductCandidates(db: Pick<Database, "insert">, tenantId: string, items: CandidateInput[], now = new Date()): Promise<void> {
  if (items.length === 0) return;
  await db
    .insert(productCandidates)
    .values(items.map((i) => ({ tenantId, ...i, lastSeenAt: now })))
    .onConflictDoUpdate({
      target: [productCandidates.tenantId, productCandidates.sku],
      set: {
        externalId: sql`excluded.external_id`,
        title: sql`excluded.title`,
        priceJpy: sql`excluded.price_jpy`,
        imageUrl: sql`excluded.image_url`,
        quantity: sql`excluded.quantity`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
    });
}

/**
 * Whether BASE lists this product but the seller did not take it into this service (no slot
 * left, or not picked). One that is picked is about to be read in, so it does not count.
 */
export async function isLeftOutBaseProduct(db: Pick<Database, "select">, tenantId: string, externalId: string): Promise<boolean> {
  const rows = await db
    .select({ sku: productCandidates.sku })
    .from(productCandidates)
    .where(and(eq(productCandidates.tenantId, tenantId), eq(productCandidates.externalId, externalId), isNull(productCandidates.pinnedAt)))
    .limit(1);
  return rows.length > 0;
}

export async function removeProductCandidates(db: Pick<Database, "delete">, tenantId: string, skus: string[]): Promise<void> {
  if (skus.length === 0) return;
  await db.delete(productCandidates).where(and(eq(productCandidates.tenantId, tenantId), inArray(productCandidates.sku, skus)));
}

/** Not seen on BASE for this long before a candidate is let go: one item can slip between two pages of a single read. */
const GONE_AFTER_MS = 60 * 60 * 1000;

/**
 * Lets go of candidates that are no longer waiting to be taken in: BASE does not list them
 * any more, or they are products here already. A picked one left behind would keep every
 * other new product out, because while anything is picked only picked ones come in.
 * `listed` is the whole shop, read in one go. An empty list says nothing.
 */
export async function forgetGoneCandidates(db: Pick<Database, "select" | "delete">, tenantId: string, listed: ReadonlySet<string>, now = new Date()): Promise<number> {
  // Table names written out: in a select from one table the column objects lose theirs.
  const isProduct = sql<boolean>`(EXISTS (SELECT 1 FROM product_master p WHERE p.tenant_id = product_candidates.tenant_id AND p.sku = product_candidates.sku)
    OR EXISTS (SELECT 1 FROM channel_listings l WHERE l.tenant_id = product_candidates.tenant_id AND l.channel = 'base' AND l.external_id = product_candidates.external_id))`;
  const rows = await db
    .select({ sku: productCandidates.sku, externalId: productCandidates.externalId, isProduct })
    .from(productCandidates)
    .where(and(eq(productCandidates.tenantId, tenantId), or(lt(productCandidates.lastSeenAt, new Date(now.getTime() - GONE_AFTER_MS)), isProduct)));
  const gone = rows.filter((r) => r.isProduct || (listed.size > 0 && !listed.has(r.externalId))).map((r) => r.sku);
  await removeProductCandidates(db, tenantId, gone);
  return gone.length;
}

/** The candidates in which `typed` is found (all of them when nothing is typed), picked ones first. `total` counts all, `found` the matching ones. */
export async function listProductCandidates(db: Database, tenantId: string, typed?: string, limit = 200) {
  const matching = and(eq(productCandidates.tenantId, tenantId), searchCondition([productCandidates.title, productCandidates.sku], typed));
  const [rows, [found], [total], [pinned]] = await Promise.all([
    db
      .select()
      .from(productCandidates)
      .where(matching)
      .orderBy(sql`${productCandidates.pinnedAt} IS NULL`, desc(productCandidates.lastSeenAt), asc(productCandidates.sku))
      .limit(limit),
    db.select({ n: count() }).from(productCandidates).where(matching),
    db.select({ n: count() }).from(productCandidates).where(eq(productCandidates.tenantId, tenantId)),
    db
      .select({ n: count() })
      .from(productCandidates)
      .where(and(eq(productCandidates.tenantId, tenantId), isNotNull(productCandidates.pinnedAt))),
  ]);
  return { candidates: rows, found: found?.n ?? 0, total: total?.n ?? 0, pinned: pinned?.n ?? 0 };
}

/** Pin (import first) or unpin a candidate. False when the candidate is unknown. */
export async function setCandidatePinned(db: Database, tenantId: string, sku: string, pinned: boolean, now = new Date()): Promise<boolean> {
  const rows = await db
    .update(productCandidates)
    .set({ pinnedAt: pinned ? now : null })
    .where(and(eq(productCandidates.tenantId, tenantId), eq(productCandidates.sku, sku)))
    .returning({ sku: productCandidates.sku });
  return rows.length > 0;
}

export async function setProductSelectionMode(db: Database, tenantId: string, on: boolean): Promise<void> {
  await db.update(tenants).set({ productSelectionMode: on }).where(eq(tenants.id, tenantId));
}

export type UnimportResult =
  | { ok: true; sku: string }
  | { ok: false; error: "not_found" | "not_base_product" | "listed_elsewhere" | "has_orders" | "has_sales" | "job_in_progress" };

/**
 * Takes a never-listed, never-sold product back out of management, freeing its slot: the
 * product (and its drafts) is removed and it returns to the candidate list, so it can be
 * picked again later (BASE itself is untouched). Serialized with product-fetch's quota lock.
 */
export async function unimportProduct(db: Database, tenantId: string, productId: string): Promise<UnimportResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${tenantId} || ':product_quota')::bigint)`);
    const [p] = await tx
      .select({ sku: productMaster.sku, source: productMaster.sourceChannel, title: productMaster.title, priceJpy: productMaster.priceJpy, images: productMaster.images, quantity: inventoryMaster.quantity })
      .from(productMaster)
      .leftJoin(inventoryMaster, eq(inventoryMaster.productId, productMaster.id))
      .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
      .for("update", { of: productMaster })
      .limit(1);
    if (!p) return { ok: false as const, error: "not_found" as const };
    if (p.source !== "base") return { ok: false as const, error: "not_base_product" as const };

    const [listed] = await tx
      .select({ n: count() })
      .from(channelListings)
      .where(
        and(
          eq(channelListings.productId, productId),
          ne(channelListings.channel, "base"),
          sql`(${channelListings.externalId} IS NOT NULL OR ${channelListings.status} IN ('published', 'publishing'))`,
        ),
      );
    if ((listed?.n ?? 0) > 0) return { ok: false as const, error: "listed_elsewhere" as const };
    const [ordered] = await tx.select({ n: count() }).from(orders).where(eq(orders.productId, productId));
    if ((ordered?.n ?? 0) > 0) return { ok: false as const, error: "has_orders" as const };
    const [sold] = await tx
      .select({ n: count() })
      .from(inventoryEvents)
      .where(and(eq(inventoryEvents.productId, productId), eq(inventoryEvents.eventType, "sale")));
    if ((sold?.n ?? 0) > 0) return { ok: false as const, error: "has_sales" as const };
    const [running] = await tx
      .select({ n: count() })
      .from(jobs)
      .where(and(inArray(jobs.status, ["pending", "processing"]), sql`${jobs.payload}->>'productId' = ${productId}`));
    if ((running?.n ?? 0) > 0) return { ok: false as const, error: "job_in_progress" as const };

    const [baseListing] = await tx
      .select({ externalId: channelListings.externalId })
      .from(channelListings)
      .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, "base")))
      .limit(1);
    await tx.delete(productMaster).where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)));
    // The merchant is choosing products now: without selection mode the freed slot would be
    // refilled by whatever BASE lists first (possibly this same product) on the next poll.
    await tx.update(tenants).set({ productSelectionMode: true }).where(eq(tenants.id, tenantId));
    await recordProductCandidates(tx, tenantId, [
      {
        sku: p.sku,
        externalId: baseListing?.externalId ?? p.sku.replace(/^base-/, ""),
        title: p.title,
        priceJpy: p.priceJpy,
        imageUrl: (p.images as string[])[0] ?? null,
        quantity: p.quantity ?? 0,
      },
    ]);
    return { ok: true as const, sku: p.sku };
  });
}

/** Slots used and free, for the selection screen. */
export async function productSlots(db: Database, tenantId: string, limit: number): Promise<{ used: number; limit: number; free: number }> {
  const used = await countManagedProducts(db, tenantId);
  return { used, limit, free: Math.max(0, limit - used) };
}
