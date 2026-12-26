import type { ExternalProduct } from "@ai-ec/core";
import { channelListings, computeSyncConfidence, createDbClient, productMaster, syncErrors, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LIVE_VARIATIONS_MESSAGE, reportLiveVariations } from "./live-variations.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "live-variations-test";

/** Decision 109: sizes or colours added on BASE to an item already on eBay as one item. */
describe.skipIf(!DATABASE_URL)("reportLiveVariations (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let productId: string;

  const item = (externalId: string, hasVariations = false): ExternalProduct => ({
    externalId,
    title: "リング",
    descriptionHtml: "",
    priceJpy: 5000,
    quantity: 3,
    images: [],
    updatedAt: new Date("2026-12-26T00:00:00Z"),
    ...(hasVariations ? { hasVariations: true } : {}),
  });
  const errors = () => db.select().from(syncErrors).where(eq(syncErrors.tenantId, tenantId)).orderBy(syncErrors.createdAt);

  async function addProduct(tenant: string, baseId: string, ebay: "published" | "pending_approval") {
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId: tenant, sku: `base-${baseId}`, sourceChannel: "base", title: "リング", descriptionJa: "", priceJpy: 5000, images: [], contentHash: "h" })
      .returning({ id: productMaster.id });
    await db.insert(channelListings).values([
      { tenantId: tenant, productId: p!.id, channel: "base", status: "published", externalId: baseId },
      { tenantId: tenant, productId: p!.id, channel: "ebay", status: ebay, externalId: ebay === "published" ? `base-${baseId}` : null },
    ]);
    return p!.id;
  }
  async function clear() {
    for (const table of ["sync_errors", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const rows = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}), (${NAME}) RETURNING id`);
    [tenantId, otherTenantId] = [rows[0]!.id, rows[1]!.id];
  });
  beforeEach(async () => {
    await clear();
    productId = await addProduct(tenantId, "100", "published");
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("says so once, however often the shop is read, without counting as eBay being unreliable", async () => {
    const before = await computeSyncConfidence(db, tenantId, "ebay");
    expect(await reportLiveVariations(db, tenantId, [item("100", true)])).toEqual({ reported: 1, closed: 0 });
    expect(await reportLiveVariations(db, tenantId, [item("100", true)])).toEqual({ reported: 0, closed: 0 });
    expect(await errors()).toEqual([
      expect.objectContaining({ productId, channel: "ebay", errorCode: "base_variations_live", errorMessage: LIVE_VARIATIONS_MESSAGE, resolved: false }),
    ]);
    expect((await computeSyncConfidence(db, tenantId, "ebay")).score).toBe(before.score);
  });

  it("leaves alone items without variations, items not on eBay, and other shops' products", async () => {
    await addProduct(tenantId, "200", "pending_approval");
    await addProduct(otherTenantId, "300", "published");
    expect(await reportLiveVariations(db, tenantId, [item("100"), item("200", true), item("300", true), item("400", true)])).toEqual({ reported: 0, closed: 0 });
    expect(await errors()).toEqual([]);
  });

  it("closes the report when the variations are gone, and speaks again when they come back", async () => {
    await reportLiveVariations(db, tenantId, [item("100", true)]);
    // Another page of the shop's list says nothing about this product.
    expect(await reportLiveVariations(db, tenantId, [item("999")])).toEqual({ reported: 0, closed: 0 });
    expect(await reportLiveVariations(db, tenantId, [item("100")])).toEqual({ reported: 0, closed: 1 });
    expect((await errors()).map((e) => e.resolved)).toEqual([true]);
    expect(await reportLiveVariations(db, tenantId, [item("100", true)])).toEqual({ reported: 1, closed: 0 });
    expect((await errors()).map((e) => e.resolved)).toEqual([true, false]);
  });

  it("closes the report when the eBay listing is no longer on sale", async () => {
    await reportLiveVariations(db, tenantId, [item("100", true)]);
    // A change waiting for approval: the listing is still on sale.
    await db.execute(sql`UPDATE channel_listings SET status = 'pending_approval' WHERE tenant_id = ${tenantId} AND channel = 'ebay'`);
    expect(await reportLiveVariations(db, tenantId, [item("100", true)])).toEqual({ reported: 0, closed: 0 });
    await db.execute(sql`UPDATE channel_listings SET status = 'delisted' WHERE tenant_id = ${tenantId} AND channel = 'ebay'`);
    expect(await reportLiveVariations(db, tenantId, [item("100", true)])).toEqual({ reported: 0, closed: 1 });
  });

  it("does not repeat a report the seller closed, until the variations have gone and come back", async () => {
    await reportLiveVariations(db, tenantId, [item("100", true)]);
    await db.execute(sql`UPDATE sync_errors SET resolved = true, created_at = now() - interval '60 days' WHERE tenant_id = ${tenantId}`);
    expect(await reportLiveVariations(db, tenantId, [item("100", true)])).toEqual({ reported: 0, closed: 0 });
    expect(await reportLiveVariations(db, tenantId, [item("100")])).toEqual({ reported: 0, closed: 0 });
    expect(await reportLiveVariations(db, tenantId, [item("100", true)])).toEqual({ reported: 1, closed: 0 });
  });
});
