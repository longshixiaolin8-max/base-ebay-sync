import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insertAppEbayProduct, insertImportedBaseProduct } from "./base-import.js";
import { createDbClient, type Database } from "./client.js";
import { applyBaseStockReport, applyReconstructedInventory, applySale, applySellerStockEdit, reconstructInventory } from "./inventory.js";
import { inventoryMaster } from "./schema.js";

/**
 * 在庫の再構築 works the stock out again from the recorded events. It may only ever write a
 * number it can prove: a product whose starting number was never recorded is left alone.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "stock-rebuild-test";
const T0 = new Date("2026-12-19T00:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe.skipIf(!DATABASE_URL)("rebuilding the stock from its history (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  const row = async () => (await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, productId)))[0]!;
  const clean = async () => {
    for (const table of ["sync_jobs", "channel_listings", "inventory_events", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    await clean();
    productId = await db.transaction((tx) =>
      insertImportedBaseProduct(
        tx,
        tenantId,
        { externalId: "100000001", title: "見本のリング", descriptionHtml: "", priceJpy: 5000, quantity: 3, images: [], updatedAt: T0 },
        { ebayDraft: false },
      ),
    );
  });

  afterAll(async () => {
    if (!db) return;
    await clean();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("does not turn a product just taken in from BASE into a sold-out one", async () => {
    expect(await reconstructInventory(db, tenantId, productId)).toMatchObject({ known: false, drifted: false, currentQuantity: 3 });
    expect(await applyReconstructedInventory(db, tenantId, productId)).toMatchObject({ applied: false });
    expect(await row()).toMatchObject({ quantity: 3, soldOut: false });
  });

  it("does not guess after a sale either, nor for a product listed on eBay alone", async () => {
    await applySale(db, tenantId, productId, 1, { channel: "ebay", sequenceAt: at(1) });
    expect(await applyReconstructedInventory(db, tenantId, productId)).toMatchObject({ known: false, applied: false });
    expect((await row()).quantity).toBe(2);

    productId = await db.transaction((tx) =>
      insertAppEbayProduct(tx, tenantId, { sku: "app-1", title: "見本", descriptionJa: "", priceJpy: 5000, quantity: 4, costJpy: null }),
    );
    expect(await applyReconstructedInventory(db, tenantId, productId)).toMatchObject({ known: false, applied: false });
    expect((await row()).quantity).toBe(4);
  });

  it("counts an eBay sale that was placed before a BASE report but handled after it", async () => {
    await applyBaseStockReport(db, tenantId, productId, 5, at(10));
    await applySale(db, tenantId, productId, 1, { channel: "ebay", sequenceAt: at(5) });
    expect((await row()).quantity).toBe(4);
    expect(await reconstructInventory(db, tenantId, productId)).toMatchObject({ known: true, reconstructedQuantity: 4, drifted: false });
  });

  it("counts an eBay sale placed before the seller set the stock but handled after it", async () => {
    await applySellerStockEdit(db, tenantId, productId, { seenQuantity: 3, newQuantity: 8, baseSeq: at(10) });
    await applySale(db, tenantId, productId, 1, { channel: "ebay", sequenceAt: at(5) });
    expect((await row()).quantity).toBe(7);
    expect(await reconstructInventory(db, tenantId, productId)).toMatchObject({ reconstructedQuantity: 7, drifted: false });
  });

  it("still repairs a number that really moved away from its history", async () => {
    await applyBaseStockReport(db, tenantId, productId, 5, at(10));
    await applySale(db, tenantId, productId, 2, { channel: "base", sequenceAt: at(20) });
    await db.update(inventoryMaster).set({ quantity: 9 }).where(eq(inventoryMaster.productId, productId));
    expect(await applyReconstructedInventory(db, tenantId, productId)).toMatchObject({ applied: true, currentQuantity: 9, reconstructedQuantity: 3 });
    expect(await row()).toMatchObject({ quantity: 3, soldOut: false });
  });
});
