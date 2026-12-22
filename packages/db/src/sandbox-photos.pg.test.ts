import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { appProductContentHash } from "./base-import.js";
import { createDbClient, type Database } from "./client.js";
import { isEbaySandboxImage, replaceAppProductImages } from "./sandbox-photos.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "sandbox-photos-test";
const SANDBOX = ["https://i.sandbox.ebayimg.com/images/g/a/s-l1600.jpg", "https://i.sandbox.ebayimg.com/images/g/b/s-l1600.jpg"];
const BASE = ["https://base-ec2.akamaized.net/images/item/origin/a.jpg", "https://base-ec2.akamaized.net/images/item/origin/b.jpg"];

it("tells eBay's Sandbox picture server apart from everything else", () => {
  expect(isEbaySandboxImage(SANDBOX[0]!)).toBe(true);
  expect(isEbaySandboxImage("https://i.ebayimg.com/images/g/a/s-l1600.jpg")).toBe(false);
  expect(isEbaySandboxImage(BASE[0]!)).toBe(false);
  expect(isEbaySandboxImage("not a url")).toBe(false);
});

describe.skipIf(!DATABASE_URL)("moving a product onto other copies of its photos (real Postgres)", () => {
  let db: Database;
  let tenantId: string;

  async function product(sku: string, images: string[]): Promise<{ id: string; hash: string }> {
    const hash = appProductContentHash({ title: "Bangle", descriptionJa: "説明", priceJpy: 9800, images });
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, title, description_ja, price_jpy, source_channel, content_hash, images, image_sizes)
          VALUES (${tenantId}, ${sku}, 'Bangle', '説明', 9800, 'ebay', ${hash}, ${JSON.stringify(images)}::jsonb, '{"x":[1,1]}'::jsonb) RETURNING id`,
    );
    return { id: row!.id, hash };
  }
  async function draft(productId: string, sourceHash: string): Promise<void> {
    await db.execute(
      sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, condition, confidence_flags)
          VALUES (${tenantId}, ${productId}, ${sourceHash}, 'Bangle', '<p>x</p>', '[]'::jsonb, '{}'::jsonb, 'USED', '{}'::jsonb)`,
    );
  }
  async function state(productId: string) {
    const [p] = await db.execute<{ images: string[]; image_sizes: unknown; content_hash: string }>(
      sql`SELECT images, image_sizes, content_hash FROM product_master WHERE id = ${productId}`,
    );
    const drafts = await db.execute<{ source_content_hash: string }>(sql`SELECT source_content_hash FROM ai_listing_draft WHERE product_id = ${productId}`);
    return { ...p!, drafts: drafts.map((d) => d.source_content_hash) };
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM ai_listing_draft WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM ai_listing_draft WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM product_master WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("swaps the photos and keeps a current draft current, so no new draft is written", async () => {
    const p = await product("app-NL1", SANDBOX);
    await draft(p.id, p.hash);
    await draft(p.id, "an-older-hash");
    expect(await replaceAppProductImages(db, tenantId, p.id, SANDBOX, BASE)).toBe(true);
    const after = await state(p.id);
    const newHash = appProductContentHash({ title: "Bangle", descriptionJa: "説明", priceJpy: 9800, images: BASE });
    expect(after).toMatchObject({ images: BASE, image_sizes: null, content_hash: newHash });
    expect(after.drafts.sort()).toEqual(["an-older-hash", newHash].sort());
  });

  it("refuses a different number of photos, a changed product, and a BASE item", async () => {
    const p = await product("app-NL2", SANDBOX);
    expect(await replaceAppProductImages(db, tenantId, p.id, SANDBOX, [BASE[0]!])).toBe(false);
    expect(await replaceAppProductImages(db, tenantId, p.id, [SANDBOX[0]!, "https://other"], BASE)).toBe(false);
    expect((await state(p.id)).images).toEqual(SANDBOX);

    const b = await product("base-123", SANDBOX);
    expect(await replaceAppProductImages(db, tenantId, b.id, SANDBOX, BASE)).toBe(false);
  });
});
