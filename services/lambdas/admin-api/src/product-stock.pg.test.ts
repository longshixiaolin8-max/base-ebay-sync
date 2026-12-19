import { contentHash, type ExternalProduct } from "@ai-ec/core";
import { applySale, channelListings, createDbClient, inventoryMaster, listProductChanges, productMaster, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type BaseItemAccess, retryProductChange, restoreProductChange } from "./product-edit.js";
import { editStock, validateStockEdit } from "./product-stock.js";

describe("validateStockEdit", () => {
  it("accepts whole numbers from 0, and refuses the rest in Japanese", () => {
    expect(validateStockEdit({ seen: 1, stock: 0 })).toEqual({ seen: 1, stock: 0 });
    expect(() => validateStockEdit({ seen: 1, stock: -1 })).toThrow("在庫数は0");
    expect(() => validateStockEdit({ seen: 1, stock: 1.5 })).toThrow("在庫数は0");
    expect(() => validateStockEdit({ stock: 2 })).toThrow("読み込み直して");
  });
});

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-stock-test";

describe.skipIf(!DATABASE_URL)("editStock (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let productId: string;
  let remote: ExternalProduct;
  const setStock = vi.fn<(stock: number) => Promise<void>>();
  const enqueueEbayUpdate = vi.fn<(productId: string, changeId: string | null) => Promise<void>>();
  const deps = (t?: string) => ({
    db,
    tenantId: t ?? tenantId,
    actor: "owner@example.com",
    baseItem: async (): Promise<BaseItemAccess> => ({
      getItem: async () => remote,
      editItem: async () => undefined,
      setStock: async (stock: number) => {
        await setStock(stock);
        remote = { ...remote, quantity: stock, updatedAt: new Date(remote.updatedAt.getTime() + 1000) };
      },
    }),
    enqueueEbayUpdate,
  });
  const inventory = async () => (await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, productId)))[0]!;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["product_change_targets", "product_changes", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    const images = ["https://base-ec2.akamaized.net/images/item/origin/a.jpg"];
    remote = { externalId: "155939715", title: "ブレスレット", descriptionHtml: "d", priceJpy: 56000, quantity: 2, images, updatedAt: new Date("2026-12-19T00:00:00Z") };
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-155939715", sourceChannel: "base", title: remote.title, descriptionJa: "d", priceJpy: 56000, images, contentHash: contentHash({ title: remote.title, descriptionHtml: "d", priceJpy: 56000, images }) })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 2, lastBaseSeq: new Date("2026-12-18T00:00:00Z") });
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "base-155939715" });
    setStock.mockReset().mockResolvedValue(undefined);
    enqueueEbayUpdate.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["product_change_targets", "product_changes", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("sets the stock on BASE, then here, then sends it to eBay, recorded in the history", async () => {
    const r = await editStock(deps(), productId, { seen: 2, stock: 5 });
    expect(setStock).toHaveBeenCalledWith(5);
    expect(r).toMatchObject({ base: { status: "applied" }, ebay: { status: "queued" }, quantity: 5 });
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(productId, r.changeId);
    const inv = await inventory();
    expect(inv).toMatchObject({ quantity: 5, soldOut: false });
    // A poll that read BASE before the edit can no longer put the old number back.
    expect(inv.lastBaseSeq!.toISOString()).toBe("2026-12-19T00:00:00.000Z");
    const [change] = await listProductChanges(db, tenantId, productId);
    expect(change).toMatchObject({ id: r.changeId, fields: { stock: { before: 2, after: 5 } } });
    expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([
      ["base", "applied"],
      ["ebay", "pending"],
    ]);
    // Not undone or re-sent later: sales may have moved the number since.
    await expect(restoreProductChange(deps(), productId, r.changeId!)).rejects.toMatchObject({ code: "nothing_to_restore" });
    await expect(retryProductChange(deps(), r.changeId!)).rejects.toMatchObject({ code: "not_retryable" });
  });

  it("refuses when the stock is no longer what the seller saw, here or on BASE", async () => {
    await expect(editStock(deps(), productId, { seen: 3, stock: 5 })).rejects.toMatchObject({ code: "stock_changed", message: expect.stringContaining("2 個") });
    remote = { ...remote, quantity: 1 }; // sold on BASE, not imported yet
    await expect(editStock(deps(), productId, { seen: 2, stock: 5 })).rejects.toMatchObject({ code: "stock_changed", message: expect.stringContaining("1 個") });
    expect(setStock).not.toHaveBeenCalled();
    expect(await listProductChanges(db, tenantId, productId)).toEqual([]);
  });

  it("waits while an eBay sale is on its way to BASE, and refuses items with variations", async () => {
    await applySale(db, tenantId, productId, 1, { channel: "ebay", externalEventId: "o1" });
    await expect(editStock(deps(), productId, { seen: 1, stock: 5 })).rejects.toMatchObject({ code: "stock_busy" });
    await db.update(inventoryMaster).set({ ebaySoldSinceBaseSync: 0 }).where(eq(inventoryMaster.productId, productId));
    remote = { ...remote, quantity: 1, hasVariations: true };
    await expect(editStock(deps(), productId, { seen: 1, stock: 5 })).rejects.toMatchObject({ code: "has_variations" });
    expect(setStock).not.toHaveBeenCalled();
  });

  it("keeps an eBay sale processed while BASE was being written: it comes off the new number", async () => {
    setStock.mockImplementationOnce(async () => {
      await applySale(db, tenantId, productId, 1, { channel: "ebay", externalEventId: "o2" });
    });
    const r = await editStock(deps(), productId, { seen: 2, stock: 5 });
    expect(r.quantity).toBe(4);
    expect(await inventory()).toMatchObject({ quantity: 4 });
  });

  it("records a BASE failure without touching the stock here, and keeps shops apart", async () => {
    setStock.mockRejectedValueOnce(new Error("BASE API error 503"));
    const r = await editStock(deps(), productId, { seen: 2, stock: 5 });
    expect(r.base).toMatchObject({ status: "failed" });
    expect(await inventory()).toMatchObject({ quantity: 2 });
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();
    await expect(editStock(deps(otherTenantId), productId, { seen: 2, stock: 5 })).rejects.toMatchObject({ code: "product_not_found" });
  });
});
