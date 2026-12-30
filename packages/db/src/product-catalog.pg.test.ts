import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countChannelListingsByStatus } from "./channel-listings.js";
import { createDbClient, type Database } from "./client.js";
import { getInventoryBreakdown } from "./inventory-breakdown.js";
import { listCatalogProducts } from "./product-catalog.js";
import { aiListingDraft, channelListings, inventoryMaster, orders, productMaster } from "./schema.js";
import { countProducts, countProductsByStatus } from "./usage.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-catalog-test";

describe.skipIf(!DATABASE_URL)("listCatalogProducts (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  const ids: Record<string, string> = {};

  async function product(t: string, sku: string, opts: { status?: string; quantity?: number | null; buffer?: number; minutesAgo: number }): Promise<string> {
    const [p] = await db
      .insert(productMaster)
      .values({
        tenantId: t,
        sku,
        sourceChannel: "base",
        title: `title ${sku}`,
        priceJpy: 1200,
        contentHash: `h-${sku}`,
        status: opts.status ?? "draft",
        images: [`https://img.example/${sku}-1.jpg`, `https://img.example/${sku}-2.jpg`],
        updatedAt: new Date(Date.now() - opts.minutesAgo * 60_000),
      })
      .returning({ id: productMaster.id });
    if (opts.quantity !== null) {
      await db.insert(inventoryMaster).values({ productId: p!.id, tenantId: t, quantity: opts.quantity ?? 1, safetyStockBuffer: opts.buffer ?? 0 });
    }
    return p!.id;
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const [a] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    const [b] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    tenantId = a!.id;
    otherTenantId = b!.id;
    ids.listed = await product(tenantId, "pc-listed", { quantity: 5, buffer: 2, minutesAgo: 1 });
    ids.error = await product(tenantId, "pc-error", { status: "ai_generated", quantity: 0, minutesAgo: 2 });
    ids.noInventory = await product(tenantId, "pc-noinv", { quantity: null, minutesAgo: 3 });
    ids.soldOut = await product(tenantId, "pc-soldout", { status: "sold_out", quantity: 0, minutesAgo: 4 });
    ids.foreign = await product(otherTenantId, "pc-foreign", { quantity: 9, minutesAgo: 0 });
    await db.insert(channelListings).values([
      { tenantId, productId: ids.listed!, channel: "base", status: "published" },
      { tenantId, productId: ids.listed!, channel: "ebay", status: "published" },
      { tenantId, productId: ids.error!, channel: "ebay", status: "error", lastError: "missing aspect" },
      { tenantId: otherTenantId, productId: ids.foreign!, channel: "ebay", status: "published" },
    ]);
    const order = (productId: string, n: number, status: string, ext: string) => ({
      tenantId,
      productId,
      channel: "ebay",
      externalOrderId: ext,
      quantity: n,
      status,
      placedAt: new Date(),
    });
    await db.insert(orders).values([order(ids.listed!, 1, "PAID", "pc-o1"), order(ids.listed!, 2, "ALLOCATED", "pc-o2"), order(ids.listed!, 4, "SHIPPED", "pc-o3")]);
    await db.insert(aiListingDraft).values([
      { tenantId, productId: ids.error!, sourceContentHash: "h", titleEn: "t", descriptionHtmlEn: "d", categoryCandidates: [], itemSpecifics: {}, condition: "USED_EXCELLENT", confidenceFlags: {} },
      { tenantId, productId: ids.error!, sourceContentHash: "h", titleEn: "t2", descriptionHtmlEn: "d2", categoryCandidates: [], itemSpecifics: {}, condition: "USED_EXCELLENT", confidenceFlags: {} },
    ]);
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["ai_listing_draft", "orders", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("counts and finds a live listing whose last update eBay refused among those that need attention", async () => {
    const set = (lastError: string | null) =>
      db.update(channelListings).set({ lastError }).where(sql`product_id = ${ids.listed!} AND channel = 'ebay'`);
    await set("The title is too long.");
    const found = await listCatalogProducts(db, tenantId, { ebaySyncStatus: "error", limit: 10, offset: 0 });
    await set(null);
    expect(found.products.map((p) => p.sku)).toEqual(["pc-listed", "pc-error"]);
    expect(found.kpi).toMatchObject({ published: 1, needsAttention: 2 });
  });

  it("says where each product is on BASE, and counts the tabs over both sites", async () => {
    const list = (filter: object) => listCatalogProducts(db, tenantId, { limit: 10, offset: 0, ...filter });
    const skus = async (filter: object) => (await list(filter)).products.map((p) => p.sku);
    await db.insert(channelListings).values([
      { tenantId, productId: ids.error!, channel: "base", status: "published", lastError: "hidden" },
      { tenantId, productId: ids.noInventory!, channel: "base", status: "published" },
    ]);
    const page = await list({});
    expect(page.products.map((p) => p.baseListingState)).toEqual(["published", "hidden", "published", null]);
    expect(page.views).toEqual({ both: 1, base_only: 1, ebay_only: 0, nowhere: 2, sold_out: 1, attention: 1, gone: 0 });
    // The tabs' counts are the lists they open, and stay the same while one is open.
    for (const [view, n] of Object.entries(page.views)) {
      const open = await list({ view });
      expect([view, open.total, open.views]).toEqual([view, n, page.views]);
    }
    expect(await skus({ view: "base_only" })).toEqual(["pc-noinv"]);
    expect(await skus({ baseState: "hidden" })).toEqual(["pc-error"]);
    expect(await skus({ baseState: "published" })).toEqual(["pc-listed", "pc-noinv"]);
    expect(await skus({ baseState: "none" })).toEqual(["pc-soldout"]);
    // Hidden on BASE while on sale on eBay is "eBay だけ".
    await db.update(channelListings).set({ lastError: "hidden" }).where(sql`product_id = ${ids.listed!} AND channel = 'base'`);
    expect((await list({})).views).toMatchObject({ both: 0, ebay_only: 1 });
    expect((await listCatalogProducts(db, otherTenantId, { limit: 10, offset: 0 })).views).toMatchObject({ both: 0, base_only: 0, ebay_only: 1 });
    expect((await list({ offset: 50, view: "ebay_only" })).total).toBe(1);
    await db.update(channelListings).set({ lastError: null }).where(sql`product_id = ${ids.listed!} AND channel = 'base'`);
    await db.execute(sql`DELETE FROM channel_listings WHERE channel = 'base' AND product_id IN (${ids.error!}, ${ids.noInventory!})`);
  });

  it("says since when BASE has not been read, and whether a shop is connected at all", async () => {
    const base = async () => (await listCatalogProducts(db, tenantId, { limit: 1, offset: 0 })).base;
    const fail = (t: string, ago: string, over: { code?: string; resolved?: boolean; channel?: string; product?: string | null } = {}) =>
      db.execute(sql`INSERT INTO sync_errors (tenant_id, channel, error_code, error_message, resolved, product_id, created_at) VALUES (${t}, ${over.channel ?? "base"}, ${over.code ?? "product_fetch_failed"}, 'x', ${over.resolved ?? false}, ${over.product ?? null}, now() - ${ago}::interval)`);
    const connect = (t: string, channel: string) => db.execute(sql`INSERT INTO oauth_connections (tenant_id, channel, external_account_id, encrypted_token, expires_at) VALUES (${t}, ${channel}, 'shop', 'x', now())`);
    try {
      await connect(otherTenantId, "base");
      await connect(tenantId, "ebay");
      await fail(otherTenantId, "9 hours");
      await fail(tenantId, "8 hours", { resolved: true });
      await fail(tenantId, "7 hours", { code: "sales_poll_failed" });
      await fail(tenantId, "6 hours", { channel: "ebay" });
      await fail(tenantId, "5 hours", { product: ids.listed! }); // one product, not the whole shop
      expect(await base()).toEqual({ connected: false, unreadSince: null });
      await connect(tenantId, "base");
      await fail(tenantId, "3 hours");
      await fail(tenantId, "1 hour");
      const now = await base();
      expect(now.connected).toBe(true);
      expect(Math.round((Date.now() - Date.parse(now.unreadSince!)) / 3600_000)).toBe(3);
    } finally {
      for (const t of ["sync_errors", "oauth_connections"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
    }
  });

  it("returns the tenant's rows newest first, with the same inventory and KPIs as the general list", async () => {
    const page = await listCatalogProducts(db, tenantId, { limit: 10, offset: 0 });
    expect(page.products.map((p) => p.sku)).toEqual(["pc-listed", "pc-error", "pc-noinv", "pc-soldout"]);
    expect(page.total).toBe(4);
    expect(page.kpi).toEqual({
      total: await countProducts(db, tenantId),
      published: await countChannelListingsByStatus(db, tenantId, "ebay", "published"),
      draft: await countProductsByStatus(db, tenantId, "ai_generated"),
      soldOut: await countProductsByStatus(db, tenantId, "sold_out"),
      needsAttention: await countChannelListingsByStatus(db, tenantId, "ebay", "error"),
    });
    expect(page.kpi).toEqual({ total: 4, published: 1, draft: 1, soldOut: 1, needsAttention: 1 });
    for (const row of page.products) {
      const { ...expected } = (await getInventoryBreakdown(db, tenantId, row.id)) ?? {};
      expect(row.inventory ?? {}).toEqual(expected);
    }
    const listed = page.products[0]!;
    expect(listed).toMatchObject({
      images: ["https://img.example/pc-listed-1.jpg", "https://img.example/pc-listed-2.jpg"],
      priceJpy: 1200,
      costJpy: null,
      ebayListingStatus: "published",
      inventory: { onHand: 5, reserved: 3, available: 5, safetyBuffer: 2, sellableByChannel: { base: 5, ebay: 3 } },
      aiDraftCount: 0,
    });
    expect(Number.isNaN(Date.parse(listed.updatedAt))).toBe(false);
    expect(page.products[1]).toMatchObject({ ebayListingStatus: "error", ebayListingError: "missing aspect", aiDraftCount: 2 });
    expect(page.products[2]!.inventory).toBeNull();
  });

  it("filters, pages, and still reports the KPIs on an empty page", async () => {
    const second = await listCatalogProducts(db, tenantId, { limit: 2, offset: 2 });
    expect(second.products.map((p) => p.sku)).toEqual(["pc-noinv", "pc-soldout"]);
    expect(second.total).toBe(4);

    expect((await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, ebaySyncStatus: "error" })).products.map((p) => p.sku)).toEqual(["pc-error"]);
    // On BASE only, or nowhere: what can still be put on eBay.
    expect((await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, ebaySyncStatus: "none" })).products.map((p) => p.sku)).toEqual(["pc-noinv", "pc-soldout"]);
    expect((await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, status: "sold_out" })).products.map((p) => p.sku)).toEqual(["pc-soldout"]);
    expect((await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, q: "NOINV" })).products.map((p) => p.sku)).toEqual(["pc-noinv"]);

    const none = await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, q: "nothing-matches" });
    expect(none).toMatchObject({ products: [], total: 0, kpi: { total: 4 } });
    const past = await listCatalogProducts(db, tenantId, { limit: 10, offset: 20 });
    expect(past).toMatchObject({ products: [], total: 4, kpi: { total: 4 } });
  });

  it("narrows to given products or sold-out stock, and reports safety stock and last sync", async () => {
    await db.execute(sql`UPDATE inventory_master SET sold_out = true WHERE product_id = ${ids.soldOut!}`);
    await db.execute(sql`UPDATE channel_listings SET last_synced_at = '2026-12-18T01:02:03Z' WHERE product_id = ${ids.listed!} AND channel = 'ebay'`);
    const some = await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, productIds: [ids.error!, ids.foreign!] });
    expect(some.products.map((p) => p.sku)).toEqual(["pc-error"]);
    expect((await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, productIds: [] })).products).toEqual([]);
    expect((await listCatalogProducts(db, tenantId, { limit: 10, offset: 0, soldOutOnly: true })).products.map((p) => p.sku)).toEqual(["pc-soldout"]);
    const all = await listCatalogProducts(db, tenantId, { limit: 10, offset: 0 });
    expect(all.products[0]).toMatchObject({ sku: "pc-listed", safetyStockBuffer: 2, lastSyncedAt: "2026-12-18T01:02:03.000Z" });
    // what is really held back, not the stored number
    await db.execute(sql`UPDATE inventory_master SET quantity = 1 WHERE product_id = ${ids.listed!}`);
    expect((await listCatalogProducts(db, tenantId, { limit: 1, offset: 0 })).products[0]).toMatchObject({ safetyStockBuffer: 0, inventory: { sellableByChannel: { base: 1, ebay: 1 } } });
    await db.execute(sql`UPDATE inventory_master SET quantity = 5 WHERE product_id = ${ids.listed!}`);
    expect(all.products[2]).toMatchObject({ sku: "pc-noinv", safetyStockBuffer: 0, lastSyncedAt: null });
  });

  it("never shows another tenant's products or counts", async () => {
    const page = await listCatalogProducts(db, otherTenantId, { limit: 10, offset: 0 });
    expect(page.products.map((p) => p.sku)).toEqual(["pc-foreign"]);
    expect(page.kpi).toEqual({ total: 1, published: 1, draft: 0, soldOut: 0, needsAttention: 0 });
  });
});
