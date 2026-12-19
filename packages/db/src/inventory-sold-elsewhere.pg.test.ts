import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { applyBaseStockReport, applySale, writeSoldElsewhereToBase, type BaseStockIo } from "./inventory.js";
import { inventoryMaster, productMaster } from "./schema.js";

/**
 * An eBay sale, BASE's stock and BASE's stock reports, end to end on a real Postgres: the
 * unit sold on eBay comes off BASE exactly once, whichever arrives first.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "sold-elsewhere-test";

describe.skipIf(!DATABASE_URL)("eBay sales reaching BASE (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  /** The fake BASE item: its stock and its `modified`, which a stock write moves on. */
  let base: { stock: number; modified: Date; hasVariations?: boolean };
  let writes: number[];
  let reads: number;

  const io = (opts: { failWrite?: boolean; slowRead?: number } = {}): BaseStockIo => ({
    readBaseStock: async () => {
      reads += 1;
      const seen = { quantity: base.stock, hasVariations: base.hasVariations };
      if (opts.slowRead) await new Promise((r) => setTimeout(r, opts.slowRead));
      return seen;
    },
    writeBaseStock: async (quantity) => {
      if (opts.failWrite) throw new Error("BASE API error 503: Service Unavailable");
      writes.push(quantity);
      base = { ...base, stock: quantity, modified: new Date(base.modified.getTime() + 60_000) };
    },
  });
  const row = async () => (await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, productId)))[0]!;
  const ebaySale = (n = 1) => applySale(db, tenantId, productId, n, { channel: "ebay", externalEventId: `eo-${Math.random()}` });
  const baseReport = () => applyBaseStockReport(db, tenantId, productId, base.stock, base.modified);
  /** The seller changes something else on BASE (a price), which moves `modified` on. */
  const baseTouched = () => {
    base = { ...base, modified: new Date(base.modified.getTime() + 60_000) };
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["inventory_events", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-1", sourceChannel: "base", title: "t", priceJpy: 1000, contentHash: "h" })
      .returning({ id: productMaster.id });
    productId = p!.id;
    base = { stock: 5, modified: new Date("2026-12-19T00:00:00Z") };
    await db.insert(inventoryMaster).values({ tenantId, productId, quantity: 5, lastBaseSeq: base.modified });
    writes = [];
    reads = 0;
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["inventory_events", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("sale, then write to BASE, then BASE's report: the unit comes off once (it used to come off twice)", async () => {
    await ebaySale();
    expect(await row()).toMatchObject({ quantity: 4, ebaySoldSinceBaseSync: 1 });

    expect(await writeSoldElsewhereToBase(db, tenantId, productId, io())).toEqual({ written: 4, covered: 1 });
    expect(base.stock).toBe(4);
    expect((await row()).ebaySoldSinceBaseSync).toBe(0);

    await baseReport(); // BASE's newer `modified` with the stock it was given
    expect((await row()).quantity).toBe(4);
  });

  it("sale, then a BASE report before the write: the unit is not put back, and BASE still gets it", async () => {
    await ebaySale();
    baseTouched();
    await baseReport(); // BASE still says 5: it does not know about the eBay sale yet
    expect(await row()).toMatchObject({ quantity: 4, ebaySoldSinceBaseSync: 1 });

    await writeSoldElsewhereToBase(db, tenantId, productId, io());
    expect(base.stock).toBe(4);
    baseTouched();
    await baseReport();
    expect(await row()).toMatchObject({ quantity: 4, ebaySoldSinceBaseSync: 0 });
  });

  it("keeps a BASE sale sales-poller has not handed over yet (writes BASE's number minus the eBay sale)", async () => {
    base = { ...base, stock: 4 }; // sold one on BASE a moment ago; not polled yet
    await ebaySale();
    await writeSoldElsewhereToBase(db, tenantId, productId, io());
    expect(writes).toEqual([3]); // writing this platform's 4 would have put BASE's sold unit back on sale
  });

  it("writes nothing when nothing is pending (another push already covered the sale)", async () => {
    expect(await writeSoldElsewhereToBase(db, tenantId, productId, io())).toEqual({ written: null, covered: 0 });
    expect(reads).toBe(0);
    expect(writes).toEqual([]);
  });

  it("keeps the units pending when the write to BASE fails, so a retry still sends them", async () => {
    await ebaySale(2);
    await expect(writeSoldElsewhereToBase(db, tenantId, productId, io({ failWrite: true }))).rejects.toThrow("503");
    expect(await row()).toMatchObject({ quantity: 3, ebaySoldSinceBaseSync: 2 });
    await writeSoldElsewhereToBase(db, tenantId, productId, io());
    expect(base.stock).toBe(3);
  });

  it("two pushes at once do not write over each other: the second waits and finds nothing left", async () => {
    await ebaySale();
    await ebaySale();
    const [a, b] = await Promise.all([
      writeSoldElsewhereToBase(db, tenantId, productId, io({ slowRead: 150 })),
      writeSoldElsewhereToBase(db, tenantId, productId, io({ slowRead: 150 })),
    ]);
    expect([a.covered, b.covered].sort()).toEqual([0, 2]);
    expect(writes).toEqual([3]);
    expect(base.stock).toBe(3);
  });

  it("an eBay sale during the push waits for it, stays pending, and goes with the next push", async () => {
    await ebaySale();
    const push = writeSoldElsewhereToBase(db, tenantId, productId, io({ slowRead: 150 }));
    await new Promise((r) => setTimeout(r, 30));
    const sale = ebaySale();
    await Promise.all([push, sale]);
    expect(await row()).toMatchObject({ quantity: 3, ebaySoldSinceBaseSync: 1 });
    await writeSoldElsewhereToBase(db, tenantId, productId, io());
    expect(base.stock).toBe(3);
    await baseReport();
    expect(await row()).toMatchObject({ quantity: 3, ebaySoldSinceBaseSync: 0 });
  });

  it("an item with variations is given the true quantity, as before", async () => {
    base = { ...base, stock: 9, hasVariations: true };
    await ebaySale();
    await writeSoldElsewhereToBase(db, tenantId, productId, io());
    expect(writes).toEqual([4]);
  });
});
