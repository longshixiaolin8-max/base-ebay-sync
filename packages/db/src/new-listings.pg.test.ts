import { newListingIdentifier } from "@ai-ec/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { baseItemContentHash, insertImportedBaseProduct, lockProductQuota } from "./base-import.js";
import { createDbClient, type Database } from "./client.js";
import {
  claimNewListingForPublish,
  baseItemsToLeaveAlone,
  countBaseItemsCreatedSince,
  countReservedListingSlots,
  createNewListing,
  discardNewListing,
  finishNewListing,
  getNewListing,
  listListingPhotoCleanup,
  listNewListings,
  NEW_LISTING_PHOTO_TTL_DAYS,
  pauseNewListing,
  PUBLISH_CLAIM_STALE_MS,
  recordNewListingProgress,
  settleListingPhotoCleanup,
  updateNewListing,
} from "./new-listings.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "new-listings-test";

describe.skipIf(!DATABASE_URL)("new listings (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM new_listings WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM new_listings WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const table of ["sync_jobs", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped}`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("saves the seller's entries, and only for this tenant", async () => {
    const l = await createNewListing(db, tenantId);
    expect(l).toMatchObject({ status: "draft", target: "both", stock: 1, photos: [] });
    const saved = await updateNewListing(db, tenantId, l.id, { titleJa: "PS4 ソフト", priceJpy: 3500, photos: ["t/l/1.jpg"] });
    expect(saved).toMatchObject({ titleJa: "PS4 ソフト", priceJpy: 3500, photos: ["t/l/1.jpg"] });
    expect(await updateNewListing(db, otherTenantId, l.id, { titleJa: "x" })).toBeNull();
    expect(await getNewListing(db, otherTenantId, l.id)).toBeNull();
    expect(await listNewListings(db, otherTenantId)).toEqual([]);
  });

  it("lets only one publish run at a time, and takes over one that was cut short", async () => {
    const l = await createNewListing(db, tenantId);
    const now = new Date();
    expect(await claimNewListingForPublish(db, tenantId, l.id, now)).not.toBeNull();
    // A second tap while the first is running.
    expect(await claimNewListingForPublish(db, tenantId, l.id, new Date(now.getTime() + 1000))).toBeNull();
    // The first never came back.
    expect(await claimNewListingForPublish(db, tenantId, l.id, new Date(now.getTime() + PUBLISH_CLAIM_STALE_MS + 60_000))).not.toBeNull();
    await finishNewListing(db, tenantId, l.id, { status: "published" });
    expect(await claimNewListingForPublish(db, tenantId, l.id, new Date(now.getTime() + 10 * PUBLISH_CLAIM_STALE_MS))).toBeNull();
  });

  it("freezes a listing once its BASE item exists: no edits, no discarding", async () => {
    const l = await createNewListing(db, tenantId);
    await claimNewListingForPublish(db, tenantId, l.id);
    await recordNewListingProgress(db, tenantId, l.id, { baseItemId: "1234" });
    await finishNewListing(db, tenantId, l.id, { status: "failed", error: "BASE API error 503" });
    expect(await updateNewListing(db, tenantId, l.id, { titleJa: "changed" })).toBeNull();
    expect(await discardNewListing(db, tenantId, l.id)).toBeNull();
    // ...but it can still be retried, carrying on from its BASE item.
    expect(await claimNewListingForPublish(db, tenantId, l.id)).toMatchObject({ baseItemId: "1234", status: "publishing" });
    expect(await countBaseItemsCreatedSince(db, tenantId, new Date(Date.now() - 60_000))).toBe(1);
    expect(await countBaseItemsCreatedSince(db, otherTenantId, new Date(Date.now() - 60_000))).toBe(0);
  });

  it("counts the product slots other listings hold, and pauses a publish to continue at once", async () => {
    const a = await createNewListing(db, tenantId);
    const b = await createNewListing(db, tenantId);
    const c = await createNewListing(db, tenantId);
    await createNewListing(db, tenantId); // a plain draft holds no slot
    await claimNewListingForPublish(db, tenantId, a.id);
    await recordNewListingProgress(db, tenantId, b.id, { baseItemId: "77" });
    await recordNewListingProgress(db, tenantId, c.id, { baseItemId: "78", productId: undefined });
    await finishNewListing(db, tenantId, c.id, { status: "failed", error: "x" });
    expect(await countReservedListingSlots(db, tenantId, "00000000-0000-0000-0000-000000000000")).toBe(3);
    expect(await countReservedListingSlots(db, tenantId, a.id)).toBe(2);
    expect(await countReservedListingSlots(db, otherTenantId, a.id)).toBe(0);

    await pauseNewListing(db, tenantId, a.id);
    expect(await getNewListing(db, tenantId, a.id)).toMatchObject({ status: "draft" });
    // Not stale, but paused: the next publish call takes it straight away.
    expect(await claimNewListingForPublish(db, tenantId, a.id)).not.toBeNull();
  });

  it("discards an unsent listing and hands back its photos to remove", async () => {
    const l = await createNewListing(db, tenantId);
    await updateNewListing(db, tenantId, l.id, { photos: ["a.jpg", "b.jpg"] });
    expect(await discardNewListing(db, otherTenantId, l.id)).toBeNull();
    expect(await discardNewListing(db, tenantId, l.id)).toEqual(["a.jpg", "b.jpg"]);
    expect(await getNewListing(db, tenantId, l.id)).toBeNull();
  });

  it("cleans up photos of listings abandoned for a week and of published ones, never of one on its way", async () => {
    const old = await createNewListing(db, tenantId);
    const onBase = await createNewListing(db, tenantId);
    await recordNewListingProgress(db, tenantId, onBase.id, { baseItemId: "99" });
    const recent = await createNewListing(db, tenantId);
    const published = await createNewListing(db, tenantId);
    await recordNewListingProgress(db, tenantId, published.id, { baseItemId: "100", photos: ["p.jpg"] });
    await finishNewListing(db, tenantId, published.id, { status: "published" });
    await db.execute(sql`UPDATE new_listings SET updated_at = now() - interval '8 days' WHERE id IN (${old.id}, ${onBase.id}, ${published.id})`);

    const found = (await listListingPhotoCleanup(db, new Date(Date.now() + 1000))).filter((r) => r.tenantId === tenantId);
    expect(found.sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { id: old.id, tenantId, kind: "abandoned" },
      { id: published.id, tenantId, kind: "published" },
    ]);
    expect(NEW_LISTING_PHOTO_TTL_DAYS).toBe(7);

    for (const row of found) await settleListingPhotoCleanup(db, row);
    expect(await getNewListing(db, tenantId, old.id)).toBeNull();
    expect(await getNewListing(db, tenantId, published.id)).toMatchObject({ status: "published", photos: [] });
    expect(await getNewListing(db, tenantId, recent.id)).not.toBeNull();
    expect((await listListingPhotoCleanup(db, new Date(Date.now() + 1000))).filter((r) => r.tenantId === tenantId)).toEqual([]);
  });

  it("tells the BASE import which new items a listing is still finishing", async () => {
    const l = await createNewListing(db, tenantId);
    await recordNewListingProgress(db, tenantId, l.id, { baseItemId: "555" });
    const ids = (...xs: string[]) => xs.map((externalId) => ({ externalId }));
    expect(await baseItemsToLeaveAlone(db, tenantId, ids("555", "556"))).toEqual(new Set(["555"]));
    expect(await baseItemsToLeaveAlone(db, otherTenantId, ids("555"))).toEqual(new Set());
    expect(await baseItemsToLeaveAlone(db, tenantId, [])).toEqual(new Set());

    // BASE created the item but the listing has not recorded its id yet: its 商品コード says whose it is.
    const unrecorded = await createNewListing(db, tenantId);
    const code = newListingIdentifier(unrecorded.id);
    expect(await baseItemsToLeaveAlone(db, tenantId, [{ externalId: "557", identifier: code }, { externalId: "558", identifier: "OTHER" }])).toEqual(
      new Set(["557"]),
    );

    // Finished in between: the product now exists, so the import still leaves the item alone.
    const item = { externalId: "555", title: "t", descriptionHtml: "", priceJpy: 1000, quantity: 1, images: [], updatedAt: new Date() };
    const productId = await db.transaction((tx) => insertImportedBaseProduct(tx, tenantId, item, { ebayDraft: false }));
    await recordNewListingProgress(db, tenantId, l.id, { productId });
    expect(await baseItemsToLeaveAlone(db, tenantId, ids("555", "556"))).toEqual(new Set(["555"]));
    // Sent to each site directly: the item is the BASE listing of a product of this service
    // (its sku is app-…), during publishing and after.
    const direct = await createNewListing(db, tenantId);
    await recordNewListingProgress(db, tenantId, direct.id, { productId, baseItemId: "559" });
    expect(await baseItemsToLeaveAlone(db, tenantId, ids("559"))).toEqual(new Set(["559"]));
    await db.execute(sql`UPDATE new_listings SET status = 'published' WHERE id = ${direct.id}`);
    expect(await baseItemsToLeaveAlone(db, tenantId, ids("559"))).toEqual(new Set(["559"]));
    // And any item that already is a product's BASE listing, whatever made it.
    await db.execute(sql`DELETE FROM new_listings WHERE id = ${direct.id}`);
    const [app] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, status, content_hash) VALUES (${tenantId}, 'app-NLTEST', 'ebay', 't', 1000, 'draft', 'h') RETURNING id`,
    );
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) VALUES (${tenantId}, ${app!.id}, 'base', '561', 'published')`);
    expect(await baseItemsToLeaveAlone(db, tenantId, ids("559", "561", "562"))).toEqual(new Set(["561"]));
    expect(await baseItemsToLeaveAlone(db, otherTenantId, ids("561"))).toEqual(new Set());
  });

  it("imports a BASE item as a product, with or without its eBay draft", async () => {
    const item = {
      externalId: `nl-${Date.now()}`,
      title: "PS4 ストリートファイター6",
      descriptionHtml: "【商品の状態】目立った傷や汚れなし",
      priceJpy: 3500,
      quantity: 1,
      images: ["https://base-ec2.akamaized.net/images/item/origin/a.jpg"],
      updatedAt: new Date(),
    };
    const both = await db.transaction(async (tx) => {
      await lockProductQuota(tx, tenantId);
      return insertImportedBaseProduct(tx, tenantId, item, { ebayDraft: true, queueNow: true, costJpy: 1200 });
    });
    const [p] = await db.execute<{ sku: string; content_hash: string; cost_jpy: number }>(
      sql`SELECT sku, content_hash, cost_jpy FROM product_master WHERE id = ${both}`,
    );
    expect(p).toEqual({ sku: `base-${item.externalId}`, content_hash: baseItemContentHash(item), cost_jpy: 1200 });
    const queued = await db.execute(sql`SELECT 1 FROM jobs WHERE type = 'ai_generate' AND payload->>'productId' = ${both}`);
    expect(queued).toHaveLength(1);
    const [outbox] = await db.execute<{ status: string }>(sql`SELECT status FROM sync_jobs WHERE product_id = ${both}`);
    expect(outbox!.status).toBe("completed");

    const baseOnly = await db.transaction((tx) => insertImportedBaseProduct(tx, tenantId, { ...item, externalId: `${item.externalId}-b` }, { ebayDraft: false }));
    expect(await db.execute(sql`SELECT 1 FROM sync_jobs WHERE product_id = ${baseOnly}`)).toHaveLength(0);
    expect(await db.execute(sql`SELECT 1 FROM jobs WHERE payload->>'productId' = ${baseOnly}`)).toHaveLength(0);
    const [listing] = await db.execute<{ channel: string; status: string }>(sql`SELECT channel, status FROM channel_listings WHERE product_id = ${baseOnly}`);
    expect(listing).toEqual({ channel: "base", status: "published" });
  });
});
