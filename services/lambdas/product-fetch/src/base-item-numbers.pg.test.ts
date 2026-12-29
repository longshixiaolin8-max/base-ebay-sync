import { channelListings, createDbClient, inventoryMaster, productMaster, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, describe, it, vi } from "vitest";

/** BASE answers item_id as a JSON number (docs.thebase.in/api/items); this service keeps it as text (decision 253). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "base-item-numbers-test";
const SHOP = "base-item-numbers-shop";
let db: Database;
let tenantId: string;
/** Only this test's own shop, never the others in the same database. */
vi.mock("@ai-ec/db", async (original) => ({
  ...(await original<typeof import("@ai-ec/db")>()),
  listWorkerEligibleTenants: async () => [{ id: tenantId }],
  tenantSyncCapabilities: () => ({ syncExistingInventory: true, onboardNewProducts: true }),
}));
vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  enqueue: async () => undefined,
  resolveOutdatedPhotoErrors: async () => 0,
  getAppCredentials: async () => ({ clientId: "c", clientSecret: "s" }),
  listConnectedAccountIds: async () => [SHOP],
  getValidAccessToken: async () => "token",
  runResumableJob: async (_db: unknown, _job: string, _after: unknown, run: () => unknown) => run(),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("a product made in this service, read back from BASE (real Postgres)", () => {
  const clear = async () => {
    for (const t of ["audit_log", "sync_jobs", "sync_errors", "product_change_targets", "product_changes", "listing_holds", "channel_listings", "inventory_events", "inventory_master", "product_candidates", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE ${`base:${SHOP}:%`}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("is not brought in a second time, and a price changed on BASE comes in", async () => {
    const [p] = await db.insert(productMaster).values({ tenantId, sku: "app-NL00000000000000B2", sourceChannel: "ebay", title: "見本", descriptionJa: "見本です。", priceJpy: 5000, images: [], contentHash: "x", updatedAt: new Date(0) }).returning({ id: productMaster.id });
    await db.insert(inventoryMaster).values({ tenantId, productId: p!.id, quantity: 1 });
    await db.insert(channelListings).values({ tenantId, productId: p!.id, channel: "base", status: "published", externalId: "100000001" });
    vi.stubGlobal("fetch", async () => Response.json({ items: [{ item_id: 100000001, title: "見本", detail: "見本です。", price: 7000, stock: 1, modified: 1_790_000_000, visible: 1, variations: [] }] }));
    await handler();
    expect((await db.execute(sql`SELECT sku, price_jpy FROM product_master WHERE tenant_id = ${tenantId} ORDER BY sku`)).map((r) => ({ ...r }))).toEqual([{ sku: "app-NL00000000000000B2", price_jpy: 7000 }]);
  });
});
