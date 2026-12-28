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
  let base: { stock: number; modified: Date; hasVariations?: boolean; deleted?: boolean };
  let writes: number[];
  let reads: number;

  const io = (opts: { failWrite?: boolean; slowRead?: number } = {}): BaseStockIo => ({
    readBaseStock: async () => {
      reads += 1;
      if (base.deleted) return null;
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

  describe("orders there was not enough stock for", () => {
    const at = (minutes: number) => new Date(Date.parse("2026-12-20T00:00:00Z") + minutes * 60_000);
    const only = async (quantity: number) => {
      base = { ...base, stock: quantity };
      await db.update(inventoryMaster).set({ quantity }).where(eq(inventoryMaster.productId, productId));
    };
    const baseOrder = (n: number, minutes: number) => {
      base = { ...base, stock: base.stock - n, modified: at(minutes) };
      return () => applySale(db, tenantId, productId, n, { channel: "base", externalEventId: `bo-${minutes}`, sequenceAt: at(minutes) });
    };

    it("says how many units an order is short when only part of it was left", async () => {
      await only(2);
      await baseOrder(1, 1)();
      expect(await ebaySale(2)).toMatchObject({ quantity: 0, soldOut: true, alreadyZero: false, short: 1 });
      expect(await ebaySale(2)).toMatchObject({ alreadyZero: true, short: 2 });
    });

    it("an order for exactly what is left is not short", async () => {
      await only(2);
      expect(await ebaySale(2)).toMatchObject({ quantity: 0, short: 0 });
    });

    it("notices the double sale when BASE's stock was read before its order", async () => {
      await only(1);
      const order = baseOrder(1, 5);
      await ebaySale();
      await baseReport(); // BASE says 0, and does not know of the eBay sale: one unit too many is sold
      expect(await order()).toMatchObject({ quantity: 0, alreadyZero: false, short: 1 });
    });

    it("counts one missing unit once, whichever of BASE's orders comes first", async () => {
      await only(2);
      const first = baseOrder(1, 5);
      const second = baseOrder(1, 6);
      await ebaySale();
      await baseReport();
      expect([(await first()).short, (await second()).short]).toEqual([1, 0]);
    });

    it("is quiet when BASE's stock covers what sold on eBay, and when the shop put more in on BASE", async () => {
      await only(2);
      const order = baseOrder(1, 5);
      await ebaySale();
      await baseReport();
      expect(await order()).toMatchObject({ quantity: 0, short: 0 });

      // Sold out, told to BASE; the shop adds one there and it sells before the next report.
      await writeSoldElsewhereToBase(db, tenantId, productId, io());
      base = { ...base, stock: 1 };
      const again = baseOrder(1, 30);
      await baseReport();
      expect(await again()).toMatchObject({ short: 0 });
    });

    it("is quiet when BASE sold stock the shop had just put in there, before any report of it", async () => {
      await only(1);
      base = { ...base, stock: 4 };
      expect(await baseOrder(3, 5)()).toMatchObject({ quantity: 0, short: 0 });
      base = { ...base, stock: 1 };
      expect(await baseOrder(1, 6)()).toMatchObject({ alreadyZero: true, short: 0 });
    });

    it("still says so when the unit sold on eBay was written to BASE after BASE's order", async () => {
      await only(1);
      const order = baseOrder(1, 5);
      await ebaySale();
      await writeSoldElsewhereToBase(db, tenantId, productId, io());
      expect(await order()).toMatchObject({ alreadyZero: true, short: 1 });
    });

    it("a sale on eBay from before BASE's last report, long told to BASE, is not a reason", async () => {
      await only(1);
      await ebaySale();
      await writeSoldElsewhereToBase(db, tenantId, productId, io());
      await baseReport();
      base = { ...base, stock: 1 };
      expect(await baseOrder(1, 60 * 24 * 30)()).toMatchObject({ short: 0 });
    });
  });

  it("an item deleted on BASE has nobody to tell; the unit is still owed if the item is ever there again", async () => {
    base = { ...base, deleted: true };
    await ebaySale();
    const told = await writeSoldElsewhereToBase(db, tenantId, productId, io());
    expect([told, writes, await row()]).toEqual([{ written: null, covered: 0, gone: true }, [], expect.objectContaining({ quantity: 4, ebaySoldSinceBaseSync: 1 })]);
    // The old shop was connected again: BASE's own number does not put the sold unit back on sale.
    base = { ...base, deleted: false, modified: new Date(base.modified.getTime() + 60_000) };
    await baseReport();
    expect(await row()).toMatchObject({ quantity: 4 });
    expect(await writeSoldElsewhereToBase(db, tenantId, productId, io())).toEqual({ written: 4, covered: 1 });
  });

  it("an item with variations is given the true quantity, as before", async () => {
    base = { ...base, stock: 9, hasVariations: true };
    await ebaySale();
    await writeSoldElsewhereToBase(db, tenantId, productId, io());
    expect(writes).toEqual([4]);
  });
});
