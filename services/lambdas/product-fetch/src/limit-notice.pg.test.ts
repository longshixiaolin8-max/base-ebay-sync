import { getPlanLimits, type ExternalProduct } from "@ai-ec/core";
import { createDbClient, listSyncErrors, syncErrors, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { upsertProducts } from "./handler.js";
import { closeLeftOut } from "./limit-notice.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "limit-notice-test";

/** Decision 161: a shop with more BASE products than its plan's slots, read every 15 minutes. */
describe.skipIf(!DATABASE_URL)("the notice about products left out (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  const item = (n: number): ExternalProduct => ({
    externalId: `9${n}`,
    title: `商品${n}`,
    descriptionHtml: "",
    priceJpy: 1000,
    quantity: 1,
    images: [],
    updatedAt: new Date("2026-12-26T00:00:00Z"),
  });
  const read = (...numbers: number[]) => upsertProducts(db, tenantId, numbers.map(item), true);
  const open = () => listSyncErrors(db, tenantId, { resolved: false });
  const rows = (tenant = tenantId) => db.select().from(syncErrors).where(eq(syncErrors.tenantId, tenant)).orderBy(syncErrors.createdAt);
  const TABLES = ["audit_log", "sync_errors", "sync_jobs", "product_candidates", "inventory_events", "channel_listings", "inventory_master", "product_master"];
  const clear = async () => {
    for (const t of TABLES) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const made = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, plan) VALUES (${NAME}, 'free'), (${NAME}, 'free') RETURNING id`);
    [tenantId, otherTenantId] = [made[0]!.id, made[1]!.id];
  });
  beforeEach(async () => {
    await clear();
    await db.execute(sql`
      INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status)
      SELECT ${tenantId}, 'base-1' || n, 'base', 't', 100, 'h', 'active' FROM generate_series(1, ${getPlanLimits("free").maxProducts}) n`);
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("is one entry however often the shop is read and however many pages it has", async () => {
    for (let i = 0; i < 3; i++) {
      await read(1, 2);
      await read(3);
    }
    expect(await rows()).toHaveLength(1);
    expect(await open()).toEqual([expect.objectContaining({ errorCode: "product_quota_exceeded", times: 1, payload: expect.objectContaining({ skus: ["base-91", "base-92", "base-93"] }) })]);
  });

  it("stays closed when the seller closed it, until another product is left out", async () => {
    await read(1, 2);
    await db.update(syncErrors).set({ resolved: true }).where(eq(syncErrors.tenantId, tenantId));
    await read(1, 2);
    await read(2);
    expect(await open()).toEqual([]);
    for (let i = 0; i < 2; i++) await read(1, 2, 3);
    expect(await open()).toEqual([expect.objectContaining({ times: 1, payload: expect.objectContaining({ skus: expect.arrayContaining(["base-93"]) }) })]);
  });

  it("settles on the pile the old import left", async () => {
    const old = { tenantId, channel: "base", errorCode: "product_quota_exceeded", errorMessage: "x" };
    await db.insert(syncErrors).values([{ ...old, payload: { skus: ["base-91"] } }, { ...old, payload: { skus: ["base-91"] } }, { ...old, payload: null, resolved: true }]);
    for (let i = 0; i < 3; i++) await read(1);
    expect(await rows()).toHaveLength(3);
  });

  it("is over when the freed slots took everything it named, though they are full again", async () => {
    const freeSlots = (n: number) =>
      db.execute(sql`UPDATE product_master SET status = 'archived' WHERE id IN (SELECT id FROM product_master WHERE tenant_id = ${tenantId} AND status = 'active' ORDER BY sku LIMIT ${n})`);
    await read(1, 2);
    await closeLeftOut(db, tenantId, false);
    expect(await open()).toHaveLength(1);
    await freeSlots(1);
    await read(1, 2);
    await closeLeftOut(db, tenantId, false);
    expect(await open()).toHaveLength(1); // one of the two is still left out
    await freeSlots(1);
    await read(1, 2);
    await closeLeftOut(db, tenantId, false);
    expect(await open()).toEqual([]);
  });

  it("is over once there is a free slot, for this shop only, and is said again the next time", async () => {
    await read(1);
    await db.insert(syncErrors).values([
      { tenantId: otherTenantId, channel: "base", errorCode: "product_quota_exceeded", errorMessage: "x", payload: { skus: ["base-91"] } },
      { tenantId, channel: "base", errorCode: "product_fetch_failed", errorMessage: "x" },
    ]);
    await closeLeftOut(db, tenantId, true);
    expect((await open()).map((e) => e.errorCode)).toEqual(["product_fetch_failed"]);
    expect((await rows(otherTenantId)).map((e) => e.resolved)).toEqual([false]);
    await read(1);
    expect((await open()).map((e) => e.errorCode).sort()).toEqual(["product_fetch_failed", "product_quota_exceeded"]);
  });
});
