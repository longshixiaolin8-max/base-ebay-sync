import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvedContentKey, contentToApprove } from "./approved-content.js";
import { createDbClient, type Database } from "./client.js";

/** Real-Postgres test (skipped without DATABASE_URL, always run in CI). */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("approvedContentKey (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;
  const idOf = (rows: Array<{ id: string }>) => rows[0]!.id;
  const key = () => approvedContentKey(db, tenantId, productId);
  const draft = (title: string) =>
    db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, condition, confidence_flags, suggested_price_usd_cents, created_at)
      VALUES (${tenantId}, ${productId}, 'h', ${title}, '<p>d</p>', '[{"ebayCategoryId":"1","label":"c"}]'::jsonb, '{"Brand":"Unbranded","Type":"Cuff"}'::jsonb, 'USED_GOOD', '{}'::jsonb, 1000, clock_timestamp())`);

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = idOf(await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('approved-content') RETURNING id`));
    productId = idOf(await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenantId}, 'base-1', 'base', 't', 100, 'h') RETURNING id`,
    ));
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM ai_listing_draft WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
    await db.$client.end();
  });

  it("changes with what the seller approves, and with nothing else", async () => {
    expect(await key()).toBeNull();
    await draft("Bracelet");
    const first = await key();
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(await approvedContentKey(db, "00000000-0000-4000-8000-000000000000", productId)).toBeNull();

    // The shop's own price, stock and photos follow by themselves; so does a price nobody set by hand.
    await db.execute(sql`UPDATE product_master SET price_jpy = 200, content_hash = 'h2' WHERE id = ${productId}`);
    await db.execute(sql`UPDATE ai_listing_draft SET source_content_hash = 'h2', suggested_price_usd_cents = 2000, seo_keywords = '["a"]'::jsonb WHERE product_id = ${productId}`);
    expect(await key()).toBe(first);

    const seen = new Set([first]);
    const changed = async () => {
      const next = await key();
      expect(seen.has(next)).toBe(false);
      seen.add(next);
    };
    await db.execute(sql`UPDATE ai_listing_draft SET price_set_by = 'merchant' WHERE product_id = ${productId}`);
    await changed();
    await db.execute(sql`UPDATE ai_listing_draft SET condition = 'NEW' WHERE product_id = ${productId}`);
    await changed();
    await db.execute(sql`UPDATE ai_listing_draft SET item_specifics = '{"Brand":"Acme","Type":"Cuff"}'::jsonb WHERE product_id = ${productId}`);
    await changed();
    await db.execute(sql`UPDATE product_master SET merchant_aspects = '{"Main Stone":"No Stone"}'::jsonb WHERE id = ${productId}`);
    await changed();
    await draft("Rewritten title");
    await changed();
  });

  it("knows whether the seller has read what they approve", async () => {
    const latest = async () => idOf(await db.execute<{ id: string }>(sql`SELECT id FROM ai_listing_draft WHERE product_id = ${productId} ORDER BY created_at DESC LIMIT 1`));
    const ask = (seen: string | null, tenant = tenantId) => contentToApprove(db, tenant, productId, seen);
    await draft("Silver Ring");
    const shown = await latest();
    expect(await ask(shown)).toEqual({ key: await key(), changed: false });

    // The seller's own correction, saved on the draft they are looking at.
    await db.execute(sql`UPDATE ai_listing_draft SET condition = 'NEW' WHERE id = ${shown}`);
    expect((await ask(shown)).changed).toBe(false);
    await db.execute(sql`UPDATE ai_listing_draft SET condition = 'USED_GOOD' WHERE id = ${shown}`);

    // Written again word for word: nothing new to read.
    await draft("Silver Ring");
    expect(await ask(shown)).toEqual({ key: await key(), changed: false });

    await draft("Gold Ring");
    expect(await ask(shown)).toEqual({ key: await key(), changed: true });
    expect((await ask(await latest())).changed).toBe(false);
    // Not told what was shown (the list), another shop's product, a draft that is no longer there.
    expect((await ask(null)).changed).toBe(false);
    expect(await ask(shown, "00000000-0000-4000-8000-000000000000")).toEqual({ key: null, changed: true });
    expect((await ask("00000000-0000-4000-8000-000000000000")).changed).toBe(true);
  });
});
