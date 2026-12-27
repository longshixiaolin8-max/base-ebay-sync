import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { schedulePublish } from "./scheduled-publish.js";
import { getTodaySummary } from "./today.js";
import { countWaitingForApproval } from "./waiting-approval.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "waiting-approval-test";

describe.skipIf(!DATABASE_URL)("products nobody approved yet (real Postgres)", () => {
  let db: Database;
  let shop: string;
  let other: string;
  const id = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["listing_holds", "channel_listings", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  let n = 0;
  const product = async (o: { status?: string; listing?: string; error?: string | null; tenantId?: string } = {}) => {
    const t = o.tenantId ?? shop;
    const p = await id(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status) VALUES (${t}, ${`base-10000000${++n}`}, 'base', 'x', 1000, 'h', ${o.status ?? "ai_generated"}) RETURNING id`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, last_error) VALUES (${t}, ${p}, 'ebay', ${o.listing ?? "pending_approval"}, ${o.error ?? null})`);
    return p;
  };
  const job = (productId: string, status: string, type = "ebay_publish", tenantId = shop) =>
    db.execute(sql`INSERT INTO jobs (type, status, payload) VALUES ('ebay_sync', ${status}, ${JSON.stringify({ type, tenantId, productId })}::jsonb)`);

  beforeAll(() => void (db = createDbClient({ connectionString: DATABASE_URL! })));
  beforeEach(async () => {
    await clear();
    n = 0;
    const tenant = () => id(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    [shop, other] = [await tenant(), await tenant()];
  });
  afterAll(async () => {
    await clear();
    await db.$client.end();
  });

  it("counts what waits for the seller, refused listings too, of this shop only", async () => {
    await product();
    await product({ listing: "error", error: "eBay refused it" });
    await product({ status: "active", listing: "published" });
    await product({ status: "draft" });
    await product({ tenantId: other });
    expect(await countWaitingForApproval(db, shop)).toBe(2);
    expect(await countWaitingForApproval(db, other)).toBe(1);
  });

  it("leaves out what was approved: on its way, or reserved for later", async () => {
    await job(await product(), "pending");
    await job(await product(), "processing");
    await schedulePublish(db, { type: "ebay_publish", tenantId: shop, productId: await product() }, new Date(Date.now() + 86_400_000));
    expect(await countWaitingForApproval(db, shop)).toBe(0);
  });

  it("counts it again once sending it is over, and is not misled by other work", async () => {
    await job(await product(), "completed");
    await job(await product(), "dead");
    const p = await product();
    await job(p, "pending", "ebay_update");
    await job(p, "pending", "ebay_publish", other);
    expect(await countWaitingForApproval(db, shop)).toBe(3);
  });

  it("counts a held product once, under its own reason", async () => {
    const short = await product({ error: "赤字防止のため出品を保留しました: 仕入れ値が未入力" });
    const held = await product();
    await db.execute(sql`INSERT INTO listing_holds (tenant_id, product_id, content_hash, gaps, reason) VALUES (${shop}, ${held}, 'h', '["no_category"]', 'needs_merchant')`);
    expect(await countWaitingForApproval(db, shop)).toBe(0);
    expect((await getTodaySummary(db, shop)).priceHolds).toBe(1);
    // The price was put right and it was approved again, for tomorrow.
    await schedulePublish(db, { type: "ebay_publish", tenantId: shop, productId: short }, new Date(Date.now() + 86_400_000));
    expect((await getTodaySummary(db, shop)).priceHolds).toBe(0);
    expect(await countWaitingForApproval(db, shop)).toBe(0);
  });
});
