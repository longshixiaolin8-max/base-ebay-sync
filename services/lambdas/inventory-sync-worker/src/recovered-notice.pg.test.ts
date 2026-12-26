/** A stock notice that failed and then went through leaves the seller's list (real Postgres, fake eBay). */
import type { ChannelAdapter } from "@ai-ec/core";
import { channelListings, createDbClient, type Database, inventoryMaster, jobs, listSyncErrors, productMaster } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const setInventory = vi.fn();
let db: Database;
let tenantId: string;
/** Only this test's jobs: other tests use the same database at the same time. */
const claimMine = async () =>
  [
    ...(await db.execute(sql`
      UPDATE jobs SET status = 'processing', updated_at = now()
      WHERE id = (SELECT id FROM jobs WHERE payload->>'tenantId' = ${tenantId} AND status = 'pending' AND available_at <= now() ORDER BY created_at LIMIT 1)
      RETURNING id, type, payload, attempts, max_attempts AS "maxAttempts"`)),
  ];
vi.mock("@ai-ec/lambda-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ai-ec/lambda-shared")>()),
  getValidAccessToken: async () => "token",
  listConnectedAccountIds: async () => ["account"],
  claimJobs: () => claimMine(),
  loadImplementedChannelAdapters: async () => ({ base: {}, ebay: { setInventory } as unknown as ChannelAdapter }),
}));
const { handler } = await import("./handler.js");

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "recovered-notice-test";

describe.skipIf(!DATABASE_URL)("a sale whose stock could not be lowered on the other site at first (real Postgres)", () => {
  const open = async () => (await listSyncErrors(db, tenantId, { resolved: false })).map((e) => `${e.errorCode}:${(e.payload as { externalOrderId?: string })?.externalOrderId ?? "-"}`).sort();
  const sell = (externalOrderId: string, externalProductId = "1") =>
    db.insert(jobs).values({
      type: NAME, // not the real queue name: another test's worker would take it
      payload: { tenantId, sale: { channel: "base", externalOrderId, externalProductId, quantitySold: 1, occurredAt: new Date().toISOString() } },
    });
  const due = () => db.execute(sql`UPDATE jobs SET available_at = now() - interval '1 minute' WHERE payload->>'tenantId' = ${tenantId} AND status = 'pending'`);
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["audit_log", "sync_errors", "sync_jobs", "orders", "inventory_events", "idempotency_keys", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    setInventory.mockReset().mockResolvedValue(undefined);
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-1", sourceChannel: "base", title: "リング", descriptionJa: "", priceJpy: 5000, images: [], contentHash: "h", status: "active" })
      .returning({ id: productMaster.id });
    await db.insert(inventoryMaster).values({ tenantId, productId: p!.id, quantity: 5 });
    await db.insert(channelListings).values([
      { tenantId, productId: p!.id, channel: "base", status: "published", externalId: "1" },
      { tenantId, productId: p!.id, channel: "ebay", status: "published", externalId: "base-1" },
    ]);
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("warns while it is not lowered, and stops once it is", async () => {
    setInventory.mockRejectedValue(new Error("socket hang up"));
    await sell("o-1");
    await handler();
    expect(await open()).toEqual(["channel_inventory_push_failed:o-1"]);
    await due();
    await handler();
    expect(await open()).toEqual(["channel_inventory_push_failed:o-1"]);

    setInventory.mockResolvedValue(undefined);
    await due();
    await handler();
    expect(setInventory).toHaveBeenLastCalledWith("token", "base-1", 4);
    expect(await open()).toEqual([]);
  });

  it("keeps the warning of another order, which has not been sent", async () => {
    setInventory.mockRejectedValue(new Error("socket hang up"));
    await sell("o-1");
    await handler();
    await sell("o-2");
    await handler();
    expect(await open()).toEqual(["channel_inventory_push_failed:o-1", "channel_inventory_push_failed:o-2"]);
    await db.execute(sql`UPDATE jobs SET available_at = now() - interval '1 minute' WHERE payload->'sale'->>'externalOrderId' = 'o-2' AND payload->>'tenantId' = ${tenantId}`);
    setInventory.mockResolvedValue(undefined);
    await handler();
    expect(await open()).toEqual(["channel_inventory_push_failed:o-1"]);
  });

  it("does the same for a sale that could not be counted at first", async () => {
    const [stock] = await db.delete(inventoryMaster).where(sql`tenant_id = ${tenantId}`).returning();
    await sell("o-3");
    await handler();
    expect((await open()).map((e) => e.split(":")[0])).toEqual(["inventory_sync_failed"]);
    await db.insert(inventoryMaster).values(stock!);
    await due();
    await handler();
    expect(await open()).toEqual([]);
  });
});
