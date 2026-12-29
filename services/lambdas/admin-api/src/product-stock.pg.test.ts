import { contentHash, type ExternalProduct } from "@ai-ec/core";
import { applySale, channelListings, createDbClient, inventoryMaster, listProductChanges, productMaster, type Database } from "@ai-ec/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type BaseItemAccess, editProduct, retryProductChange, restoreProductChange } from "./product-edit.js";
import { inTurn } from "./in-turn.js";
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
  let deleted = false;
  const setStock = vi.fn<(stock: number) => Promise<void>>();
  const enqueueEbayUpdate = vi.fn<(productId: string, changeId: string | null) => Promise<void>>();
  const deps = (t?: string) => ({
    db,
    tenantId: t ?? tenantId,
    actor: "owner@example.com",
    baseItem: async (): Promise<BaseItemAccess> => ({
      getItem: async () => (deleted ? null : remote),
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
    for (const table of ["idempotency_keys", "product_change_targets", "product_changes", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    const images = ["https://base-ec2.akamaized.net/images/item/origin/a.jpg"];
    remote = { externalId: "100000001", title: "ブレスレット", descriptionHtml: "d", priceJpy: 56000, quantity: 2, images, updatedAt: new Date("2026-12-19T00:00:00Z") };
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-100000001", sourceChannel: "base", title: remote.title, descriptionJa: "d", priceJpy: 56000, images, contentHash: contentHash({ title: remote.title, descriptionHtml: "d", priceJpy: 56000, images }) })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 2, lastBaseSeq: new Date("2026-12-18T00:00:00Z") });
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "base-100000001", publishedAt: new Date("2026-12-01T00:00:00Z") });
    deleted = false;
    setStock.mockReset().mockResolvedValue(undefined);
    enqueueEbayUpdate.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["idempotency_keys", "product_change_targets", "product_changes", "inventory_events", "channel_listings", "inventory_master", "product_master", "listing_templates"]) {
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

  it.each(["base", "app"])("the same change sent twice at the same moment counts once (%s)", async (home) => {
    if (home === "app") await db.update(productMaster).set({ sku: "app-NL0000000000000001", sourceChannel: "ebay" }).where(eq(productMaster.id, productId));
    await db.update(inventoryMaster).set({ quantity: 5 }).where(eq(inventoryMaster.productId, productId));
    remote = { ...remote, quantity: 5 };
    setStock.mockImplementation(() => new Promise((r) => setTimeout(r, 40)));
    const change = () => inTurn(db, tenantId, productId, () => editStock(deps(), productId, { seen: 5, stock: 3 }));
    const results = await Promise.allSettled([change(), change()]);
    expect(await inventory()).toMatchObject({ quantity: 3 });
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await listProductChanges(db, tenantId, productId)).length).toBe(1);
    await expect(change()).rejects.toMatchObject({ code: "stock_changed" });
  });

  it("waits while an eBay sale is on its way to BASE, and refuses items with variations", async () => {
    await applySale(db, tenantId, productId, 1, { channel: "ebay", externalEventId: "o1" });
    await expect(editStock(deps(), productId, { seen: 1, stock: 5 })).rejects.toMatchObject({ code: "stock_busy" });
    await db.update(inventoryMaster).set({ ebaySoldSinceBaseSync: 0 }).where(eq(inventoryMaster.productId, productId));
    remote = { ...remote, quantity: 1, hasVariations: true };
    await expect(editStock(deps(), productId, { seen: 1, stock: 5 })).rejects.toMatchObject({ code: "has_variations" });
    expect(setStock).not.toHaveBeenCalled();
  });

  it("deleted on BASE and still on eBay: the number here is the stock, also after a sale BASE cannot be told about", async () => {
    deleted = true;
    await applySale(db, tenantId, productId, 1, { channel: "ebay", externalEventId: "o1" });
    await expect(editStock(deps(), productId, { seen: 2, stock: 5 })).rejects.toMatchObject({ code: "stock_changed" });
    const r = await editStock(deps(), productId, { seen: 1, stock: 3 });
    expect(r).toMatchObject({ ebay: { status: "queued" }, quantity: 3 });
    expect(r.base).toBeUndefined();
    expect(setStock).not.toHaveBeenCalled();
    expect(await inventory()).toMatchObject({ quantity: 3, soldOut: false });
    expect((await listProductChanges(db, tenantId, productId))[0]!.targets.map((t) => t.channel)).toEqual(["ebay"]);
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

  describe("a product listed from this service to eBay alone (no BASE item)", () => {
    let appId: string;
    const noBase = vi.fn();
    const appDeps = () => ({ ...deps(), baseItem: async () => (noBase(), null) });
    const appInventory = async () => (await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, appId)))[0]!;

    beforeEach(async () => {
      noBase.mockReset();
      const images = ["https://i.ebayimg.test/1.jpg"];
      const [p] = await db
        .insert(productMaster)
        .values({ tenantId, sku: "app-NL0123456789ABCDEF", sourceChannel: "ebay", title: "時計", descriptionJa: "動作品", priceJpy: 8000, images, contentHash: contentHash({ title: "時計", descriptionHtml: "動作品", priceJpy: 8000, images }) })
        .returning({ id: productMaster.id });
      appId = p!.id;
      await db.insert(inventoryMaster).values({ tenantId, productId: appId, quantity: 1 });
      await db.insert(channelListings).values({ tenantId, productId: appId, channel: "ebay", status: "published", externalId: "app-NL0123456789ABCDEF", publishedAt: new Date("2026-12-01T00:00:00Z") });
    });

    it("sets the stock here and sends it to eBay, without BASE, recorded in the history", async () => {
      const r = await editStock(appDeps(), appId, { seen: 1, stock: 3 });
      expect(r).toMatchObject({ ebay: { status: "queued" }, quantity: 3 });
      expect(r.base).toBeUndefined();
      expect(noBase).not.toHaveBeenCalled();
      expect(setStock).not.toHaveBeenCalled();
      expect(enqueueEbayUpdate).toHaveBeenCalledWith(appId, r.changeId);
      expect(await appInventory()).toMatchObject({ quantity: 3, soldOut: false, lastBaseSeq: null });
      const [change] = await listProductChanges(db, tenantId, appId);
      expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([["ebay", "pending"]]);
      const [ev] = await db.execute<{ channel: string; absolute_quantity: number }>(
        sql`SELECT channel, absolute_quantity FROM inventory_events WHERE product_id = ${appId} AND event_type = 'base_stock_report'`,
      );
      expect(ev).toEqual({ channel: "ebay", absolute_quantity: 3 });
    });

    it("refuses a stale number, but an eBay sale (which never goes to BASE) does not block it", async () => {
      await applySale(db, tenantId, appId, 1, { channel: "ebay", externalEventId: "app-o1" });
      await expect(editStock(appDeps(), appId, { seen: 1, stock: 3 })).rejects.toMatchObject({ code: "stock_changed", message: expect.stringContaining("0 個") });
      const r = await editStock(appDeps(), appId, { seen: 0, stock: 2 });
      expect(r.quantity).toBe(2);
      expect(await appInventory()).toMatchObject({ quantity: 2, soldOut: false });
    });

    it("edits the Japanese here (no BASE): the English is regenerated, a price alone goes to eBay", async () => {
      const text = await editProduct(appDeps(), appId, { titleJa: "腕時計 セイコー" });
      expect(text).toMatchObject({ ebay: { status: "regenerating" } });
      expect(text.base).toBeUndefined();
      expect(noBase).not.toHaveBeenCalled();
      const [p] = await db.select().from(productMaster).where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, appId)));
      expect(p).toMatchObject({ title: "腕時計 セイコー" });
      expect(p!.contentHash).toBe(contentHash({ title: "腕時計 セイコー", descriptionHtml: "動作品", priceJpy: 8000, images: p!.images }));
      expect(enqueueEbayUpdate).toHaveBeenLastCalledWith(appId, null);

      const price = await editProduct(appDeps(), appId, { priceJpy: 9000 });
      expect(price).toMatchObject({ ebay: { status: "queued" } });
      expect(enqueueEbayUpdate).toHaveBeenLastCalledWith(appId, price.changeId);
      const [after] = await db.select().from(productMaster).where(eq(productMaster.id, appId));
      expect(after!.priceJpy).toBe(9000);

      // And it can be undone like any edit.
      const undo = await restoreProductChange(appDeps(), appId, price.changeId!);
      expect(undo.fields).toMatchObject({ priceJpy: { before: 9000, after: 8000 } });
    });

    describe("also listed on BASE (sent there directly)", () => {
      const edits: Array<Record<string, unknown>> = [];
      let failEdit = false;
      const withBase = () => ({
        ...deps(),
        baseItem: async (): Promise<BaseItemAccess> => ({
          getItem: async () => (deleted ? null : remote),
          editItem: async (f: Record<string, unknown>) => {
            if (failEdit) {
              failEdit = false;
              throw new Error("BASE API error 503: busy");
            }
            edits.push(f);
          },
          setStock: async (stock: number) => {
            await setStock(stock);
            remote = { ...remote, quantity: stock };
          },
        }),
      });

      beforeEach(async () => {
        edits.length = 0;
        failEdit = false;
        await db.insert(channelListings).values({ tenantId, productId: appId, channel: "base", status: "published", externalId: "777" });
        remote = { externalId: "777", title: "時計", descriptionHtml: "動作品\n\n発送は3営業日以内です。", priceJpy: 8000, quantity: 1, images: [], updatedAt: new Date() };
        await db.execute(sql`DELETE FROM listing_templates WHERE tenant_id = ${tenantId}`);
        await db.execute(sql`INSERT INTO listing_templates (tenant_id, channel, ebay_category_id, body) VALUES (${tenantId}, 'base', '', '発送は3営業日以内です。')`);
      });

      it("stock: BASE first, then here, then eBay; refused while BASE shows another number or an eBay sale is on its way", async () => {
        remote = { ...remote, quantity: 0 }; // sold on BASE, not here yet
        await expect(editStock(withBase(), appId, { seen: 1, stock: 3 })).rejects.toMatchObject({ code: "stock_changed" });
        remote = { ...remote, quantity: 1 };
        await db.update(inventoryMaster).set({ ebaySoldSinceBaseSync: 1 }).where(eq(inventoryMaster.productId, appId));
        await expect(editStock(withBase(), appId, { seen: 1, stock: 3 })).rejects.toMatchObject({ code: "stock_busy" });
        await db.update(inventoryMaster).set({ ebaySoldSinceBaseSync: 0 }).where(eq(inventoryMaster.productId, appId));
        expect(setStock).not.toHaveBeenCalled();

        const r = await editStock(withBase(), appId, { seen: 1, stock: 3 });
        expect(setStock).toHaveBeenCalledWith(3);
        expect(r).toMatchObject({ base: { status: "applied" }, ebay: { status: "queued" }, quantity: 3 });
        const [change] = await listProductChanges(db, tenantId, appId);
        expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([
          ["base", "applied"],
          ["ebay", "pending"],
        ]);
      });

      it("stock: with its BASE item deleted, it goes on as a product on eBay alone", async () => {
        deleted = true;
        await db.update(inventoryMaster).set({ ebaySoldSinceBaseSync: 1 }).where(eq(inventoryMaster.productId, appId));
        expect(await editStock(withBase(), appId, { seen: 1, stock: 3 })).toMatchObject({ ebay: { status: "queued" }, quantity: 3 });
        expect(setStock).not.toHaveBeenCalled();
      });

      it("stock: units held back on another site after a sale do not make BASE's own number look wrong", async () => {
        await db.update(inventoryMaster).set({ safetyStockBuffer: 1 }).where(eq(inventoryMaster.productId, appId));
        const r = await editStock(withBase(), appId, { seen: 1, stock: 3 });
        expect(setStock).toHaveBeenCalledWith(3);
        expect(r).toMatchObject({ base: { status: "applied" }, quantity: 3 });
      });

      it("stock: a BASE failure changes nothing here", async () => {
        setStock.mockRejectedValueOnce(new Error("BASE API error 503: busy"));
        const r = await editStock(withBase(), appId, { seen: 1, stock: 3 });
        expect(r.base).toMatchObject({ status: "failed" });
        expect(await appInventory()).toMatchObject({ quantity: 1 });
        expect(enqueueEbayUpdate).not.toHaveBeenCalled();
      });

      it("Japanese: written here, sent to BASE (keeping the shop's template), the English regenerated; a BASE failure is retried with what is current", async () => {
        const r = await editProduct(withBase(), appId, { descriptionJa: "動作品です" });
        expect(r).toMatchObject({ base: { status: "applied" }, ebay: { status: "regenerating" } });
        expect(edits).toEqual([{ detail: "動作品です\n\n発送は3営業日以内です。" }]);

        failEdit = true;
        const failed = await editProduct(withBase(), appId, { titleJa: "腕時計" });
        expect(failed.base).toMatchObject({ status: "failed" });
        // Still written here and on its way to eBay: this service holds the content.
        const [p] = await db.select().from(productMaster).where(eq(productMaster.id, appId));
        expect(p!.title).toBe("腕時計");
        await editProduct(withBase(), appId, { priceJpy: 9500 }); // a later change, sent at once
        const retried = await retryProductChange(withBase(), failed.changeId!);
        expect(retried.base).toMatchObject({ status: "applied" });
        expect(edits.at(-1)).toEqual({ title: "腕時計" });
        expect(edits).toContainEqual({ price: 9500 });
      });
    });
  });
});
