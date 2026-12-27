import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvedContentKey, CHANGED_AFTER_APPROVAL } from "./approved-content.js";
import { createDbClient, type Database } from "./client.js";
import { cancelScheduledPublish, scheduledPublishes, schedulePublish, settleScheduledPublish } from "./scheduled-publish.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "scheduled-publish-test";
const inHours = (h: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + h * 3_600_000);

describe.skipIf(!DATABASE_URL)("a listing approved for later (real Postgres)", () => {
  let db: Database;
  let shop: string;
  let other: string;
  let ring: string;
  let bag: string;
  const id = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["audit_log", "ai_listing_draft", "channel_listings", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  const waiting = async () => [...(await db.execute<{ product: string; due: boolean }>(sql`SELECT payload ->> 'productId' AS product, available_at <= now() AS due FROM jobs WHERE payload ->> 'tenantId' = ${shop} ORDER BY created_at`))];
  const reserve = async (productId: string, at: Date, tenantId = shop) => {
    const approvedContent = await approvedContentKey(db, tenantId, productId);
    await schedulePublish(db, { type: "ebay_publish", tenantId, productId, approvedContent }, at);
  };
  const draft = (titleEn: string) => db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition)
    VALUES (${shop}, ${ring}, 'h', ${titleEn}, '<p>x</p>', '[]', '{}', '{}', 'NEW')`);

  beforeAll(() => void (db = createDbClient({ connectionString: DATABASE_URL! })));
  beforeEach(async () => {
    await clear();
    const tenant = () => id(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    const product = (t: string, sku: string) => id(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${t}, ${sku}, 'base', ${sku}, 1000, 'h') RETURNING id`);
    [shop, other] = [await tenant(), await tenant()];
    [ring, bag] = [await product(shop, "base-100000001"), await product(shop, "base-100000002")];
    await draft("Sample Ring");
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status) VALUES (${shop}, ${ring}, 'ebay', 'pending_approval')`);
  });
  afterAll(async () => {
    await clear();
    await db.$client.end();
  });

  it("waits for its time, and a second approval takes the place of the first", async () => {
    await reserve(ring, inHours(5));
    await reserve(bag, inHours(5));
    const later = inHours(48);
    await reserve(ring, later);
    expect(await waiting()).toEqual([{ product: bag, due: false }, { product: ring, due: false }]);
    const found = await scheduledPublishes(db, shop, [ring, bag]);
    expect(found.get(ring)!.at).toEqual(later);
    expect(found.size).toBe(2);
    expect((await scheduledPublishes(db, other, [ring])).size).toBe(0);
  });

  it("is taken back only by its own shop, and leaves other work of the product alone", async () => {
    await reserve(ring, inHours(5));
    await db.execute(sql`INSERT INTO jobs (type, payload) VALUES ('ebay_sync', ${JSON.stringify({ type: "ebay_publish", tenantId: shop, productId: ring })}::jsonb)`);
    expect(await cancelScheduledPublish(db, other, ring)).toBe(false);
    expect(await cancelScheduledPublish(db, shop, ring)).toBe(true);
    expect(await cancelScheduledPublish(db, shop, ring)).toBe(false);
    expect(await waiting()).toEqual([{ product: ring, due: true }]);
  });

  it("is no reservation any more once a worker has taken it", async () => {
    await reserve(ring, inHours(5));
    await db.execute(sql`UPDATE jobs SET status = 'processing' WHERE payload ->> 'productId' = ${ring}`);
    expect((await scheduledPublishes(db, shop, [ring])).size).toBe(0);
    expect(await cancelScheduledPublish(db, shop, ring)).toBe(false);
  });

  it("stays when the English comes back the same, and is dropped with a reason when it does not", async () => {
    const settle = () => settleScheduledPublish(db, shop, ring, "test");
    const note = async () => (await db.execute<{ error: string | null }>(sql`SELECT last_error AS error FROM channel_listings WHERE product_id = ${ring}`))[0]!.error;
    expect(await settle()).toBe("none");
    await reserve(ring, inHours(5));
    await draft("Sample Ring");
    expect([await settle(), await note()]).toEqual(["kept", null]);
    await draft("Another Ring");
    expect([await settle(), await note()]).toEqual(["dropped", CHANGED_AFTER_APPROVAL]);
    expect(await waiting()).toEqual([]);
  });
});
