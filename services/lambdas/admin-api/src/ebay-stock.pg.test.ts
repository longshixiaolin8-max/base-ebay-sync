import { applySale, auditLog, channelListings, createDbClient, type Database, inventoryMaster, productMaster, syncErrors } from "@ai-ec/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EbayStockError, type EbayStockPort, ebayStockState, matchEbayStock } from "./ebay-stock.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "ebay-stock-test";

describe.skipIf(!DATABASE_URL)("matching eBay's stock (real Postgres, fake eBay)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  let live: number | null;
  const write = vi.fn<EbayStockPort["write"]>();
  const port: EbayStockPort = { read: async () => live, write };
  const press = (body: unknown) => matchEbayStock(db, tenantId, "shop@example.com", productId, body, port);
  const code = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => (e instanceof EbayStockError ? e.code : String(e)));
  const openReports = () => db.select().from(syncErrors).where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.resolved, false)));
  const clean = async () => {
    for (const table of ["audit_log", "sync_errors", "inventory_events", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };
  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clean();
    write.mockReset().mockImplementation(async (_sku, quantity) => void (live = quantity));
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "s1", sourceChannel: "base", title: "リング", descriptionJa: "", priceJpy: 9000, images: [], contentHash: "h" })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 3, safetyStockBuffer: 1 });
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", externalId: "s1", status: "published" });
    await db.insert(syncErrors).values({ tenantId, productId, channel: "ebay", errorCode: "inventory_drift", errorMessage: "x" });
    live = 5;
  });
  afterAll(async () => {
    if (!db) return;
    await clean();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("shows both numbers without changing anything, then lowers eBay's to the one shown", async () => {
    expect(await ebayStockState(db, tenantId, productId, port)).toEqual({ live: 5, expected: 2 });
    expect(write).not.toHaveBeenCalled();
    expect(await press({ live: 5, expected: 2 })).toEqual({ live: 2, expected: 2, changed: true });
    expect(write).toHaveBeenCalledExactlyOnceWith("s1", 2);
    expect(await openReports()).toEqual([]);
    expect(await db.select().from(auditLog).where(eq(auditLog.tenantId, tenantId))).toEqual([
      expect.objectContaining({ action: "ebay_stock_matched", before: { quantity: 5 }, after: { quantity: 2 } }),
    ]);
  });

  it("never raises eBay's number: one may have just sold there", async () => {
    live = 1;
    expect(await code(press({ live: 1, expected: 2 }))).toBe("ebay_has_fewer");
    expect(write).not.toHaveBeenCalled();
    expect(await openReports()).toHaveLength(1);
  });

  it("sends nothing when a number is not the one the seller saw, or was not given", async () => {
    expect(await code(press({ live: 4, expected: 2 }))).toBe("stock_moved");
    expect(await code(press({ live: 5, expected: 3 }))).toBe("stock_moved");
    for (const body of [null, {}, { live: 5 }, { live: "5", expected: 2 }]) expect(await code(press(body))).toBe("invalid_request");
    expect(write).not.toHaveBeenCalled();
  });

  it("closes the report without writing when the numbers already agree", async () => {
    live = 2;
    expect(await press({ live: 5, expected: 2 })).toMatchObject({ changed: false });
    expect(write).not.toHaveBeenCalled();
    expect(await openReports()).toEqual([]);
  });

  it("keeps a listing held back for a loss at 0, and refuses one that is not on eBay", async () => {
    await db.update(channelListings).set({ pausedReason: "loss" }).where(eq(channelListings.productId, productId));
    expect(await ebayStockState(db, tenantId, productId, port)).toEqual({ live: 5, expected: 0 });
    await db.update(channelListings).set({ status: "delisted" }).where(eq(channelListings.productId, productId));
    expect(await code(ebayStockState(db, tenantId, productId, port))).toBe("not_on_ebay");
    await db.update(channelListings).set({ status: "published" }).where(eq(channelListings.productId, productId));
    live = null;
    expect(await code(ebayStockState(db, tenantId, productId, port))).toBe("not_found_on_ebay");
  });

  it("keeps the report open when eBay refuses, and makes a sale handled meanwhile wait", async () => {
    write.mockRejectedValueOnce(new Error("eBay API error 500"));
    expect(await code(press({ live: 5, expected: 2 }))).toContain("500");
    expect(await openReports()).toHaveLength(1);

    const order: string[] = [];
    let sale: Promise<unknown> | undefined;
    write.mockImplementationOnce(async () => {
      sale = applySale(db, tenantId, productId, 1, { channel: "base" }).then(() => order.push("sale"));
      await new Promise((r) => setTimeout(r, 150));
      order.push("eBay told");
    });
    await press({ live: 5, expected: 2 });
    await sale;
    expect(order).toEqual(["eBay told", "sale"]);
  });
});
