import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { syncErrors } from "./schema.js";
import { closeOrderRecordErrors, closeSyncError, getSyncError, listSyncErrors } from "./sync-error-list.js";
import { getTodaySummary } from "./today.js";

/** Real-Postgres test (skipped without DATABASE_URL, always run in CI). */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("the seller's error list (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let ring: string;
  let bag: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const id = async (q: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(q))[0]!.id;
    tenantId = await id(sql`INSERT INTO tenants (name) VALUES ('errors-a') RETURNING id`);
    otherTenantId = await id(sql`INSERT INTO tenants (name) VALUES ('errors-b') RETURNING id`);
    const product = (sku: string) =>
      id(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenantId}, ${sku}, 'base', ${`title ${sku}`}, 100, 'h') RETURNING id`);
    ring = await product("ring");
    bag = await product("bag");
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenantId}, ${otherTenantId})`);
    await db.$client.end();
  });

  let minute = 0;
  const add = async (row: Partial<typeof syncErrors.$inferInsert>): Promise<string> => {
    const [r] = await db
      .insert(syncErrors)
      .values({ tenantId, channel: "ebay", errorCode: "ebay_publish_failed", errorMessage: "x", createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute++)), ...row })
      .returning({ id: syncErrors.id });
    return r!.id;
  };
  const open = async () => (await listSyncErrors(db, tenantId, { resolved: false })).map((e) => ({ id: e.id, times: e.times }));
  const counted = async () => (await getTodaySummary(db, tenantId)).syncErrors;

  it("shows a product eBay refused three times once, with its name and count, and counts it once", async () => {
    await add({ productId: ring });
    await add({ productId: ring });
    const last = await add({ productId: ring });
    const list = await listSyncErrors(db, tenantId, { resolved: false });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: last, times: 3, productTitle: "title ring", firstAt: expect.any(Date) });
    expect(list[0]!.firstAt.getTime()).toBeLessThan(list[0]!.createdAt.getTime());
    expect(await counted()).toBe(1);
  });

  it("keeps different products, kinds and sites apart, newest first", async () => {
    const a = await add({ productId: ring });
    const b = await add({ productId: bag });
    const c = await add({ productId: ring, errorCode: "inventory_drift" });
    const d = await add({ productId: ring, errorCode: "inventory_drift", channel: "base" });
    const e = await add({ errorCode: "sales_poll_failed", channel: "base" });
    const f = await add({ errorCode: "sales_poll_failed", channel: null });
    expect((await open()).map((x) => x.id)).toEqual([f, e, d, c, b, a]);
    expect(await counted()).toBe(6);
  });

  it("never merges two orders of one product, but does merge retries of the same order", async () => {
    for (const externalOrderId of ["1", "2", "2"]) await add({ productId: ring, errorCode: "possible_double_sale", payload: { externalOrderId } });
    for (const externalOrderId of ["1", "2"]) await add({ errorCode: "inventory_sync_failed", payload: { sale: { externalOrderId } } });
    for (const externalOrderId of ["1", "2"]) await add({ errorCode: "ebay_sale_not_linked", payload: { externalOrderId } });
    await add({ productId: ring, errorCode: "shipping_notice_email_failed", channel: "base" });
    await add({ productId: ring, errorCode: "shipping_notice_email_failed", channel: "base" });
    expect((await open()).map((x) => x.times).sort()).toEqual([1, 1, 1, 1, 1, 1, 1, 2]);
    expect(await getTodaySummary(db, tenantId)).toMatchObject({ syncErrors: 8, doubleSales: 2 });
  });

  it("closes the entry with its earlier rows, and leaves other entries, later rows and other shops open", async () => {
    await add({ productId: ring });
    const seen = await add({ productId: ring });
    const later = await add({ productId: ring });
    const other = await add({ productId: bag });
    const foreign = await add({ tenantId: otherTenantId });
    expect(await closeSyncError(db, tenantId, foreign)).toBe(0);
    expect(await closeSyncError(db, tenantId, seen)).toBe(2);
    expect(await open()).toEqual([
      { id: other, times: 1 },
      { id: later, times: 1 },
    ]);
    expect(await closeSyncError(db, tenantId, seen)).toBe(0);
    expect(await closeSyncError(db, tenantId, "not-an-id")).toBe(0);
    const [f] = await db.select().from(syncErrors).where(eq(syncErrors.id, foreign));
    expect(f!.resolved).toBe(false);
  });

  it("closes a row written in the same millisecond as the database's own clock gives it", async () => {
    const [r] = await db.insert(syncErrors).values({ tenantId, productId: ring, errorCode: "x", errorMessage: "x" }).returning({ id: syncErrors.id });
    expect(await closeSyncError(db, tenantId, r!.id)).toBe(1);
  });

  it("closes the errors of an order once it is recorded, and no other order's or product's", async () => {
    const row = { productId: ring, channel: "base", errorCode: "order_record_failed" };
    await add({ ...row, payload: { externalOrderId: "1" } });
    await add({ ...row, payload: { externalOrderId: "1" } });
    const left = [
      await add({ ...row, payload: { externalOrderId: "11" } }),
      await add({ ...row, productId: bag, payload: { externalOrderId: "1" } }),
      await add({ ...row, channel: "ebay", payload: { externalOrderId: "1" } }),
      await add({ ...row, errorCode: "possible_double_sale", payload: { externalOrderId: "1" } }),
    ];
    const order = { tenantId, channel: "base", externalOrderId: "1", productId: ring };
    expect(await closeOrderRecordErrors(db, { ...order, tenantId: otherTenantId })).toBe(0);
    expect(await closeOrderRecordErrors(db, order)).toBe(2);
    expect((await open()).map((x) => x.id).sort()).toEqual([...left].sort());
  });

  it("reads one error by id, open or closed, only for its own shop", async () => {
    const first = await add({ productId: ring });
    const last = await add({ productId: ring });
    expect(await getSyncError(db, tenantId, last)).toMatchObject({ error: { id: last, times: 2, productTitle: "title ring" }, history: [{ id: last }, { id: first }] });
    await closeSyncError(db, tenantId, last);
    expect(await getSyncError(db, tenantId, last)).toMatchObject({ error: { resolved: true, times: 1 } });
    expect((await listSyncErrors(db, tenantId, { resolved: true })).map((e) => e.id)).toEqual([last, first]);
    expect(await getSyncError(db, otherTenantId, last)).toBeNull();
    expect(await getSyncError(db, tenantId, "e1")).toBeNull();
  });
});
