import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { appProductContentHash } from "./base-import.js";
import { createDbClient, type Database } from "./client.js";
import { photoOrderProblem, reorderAppProductPhotos } from "./product-photos.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-photos-test";
const P = ["https://i.ebayimg.com/a.jpg", "https://i.ebayimg.com/b.jpg", "https://i.ebayimg.com/c.jpg"];

it("accepts a reorder or a removal of the seller's own photos only", () => {
  expect(photoOrderProblem(P, [P[2]!, P[0]!, P[1]!])).toBeNull();
  expect(photoOrderProblem(P, [P[1]!])).toBeNull();
  expect(photoOrderProblem(P, P)).toBe("unchanged");
  expect(photoOrderProblem(P, [])).toBe("invalid");
  expect(photoOrderProblem(P, [P[0]!, P[0]!])).toBe("invalid");
  expect(photoOrderProblem(P, ["https://example.com/new.jpg"])).toBe("invalid");
});

describe.skipIf(!DATABASE_URL)("reordering and removing a product's photos (real Postgres)", () => {
  let db: Database;
  let tenantId: string;

  async function product(sku: string, images: string[]): Promise<{ id: string; hash: string }> {
    const hash = appProductContentHash({ title: "Bangle", descriptionJa: "説明", priceJpy: 9800, images });
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, title, description_ja, price_jpy, source_channel, content_hash, images, image_sizes)
          VALUES (${tenantId}, ${sku}, 'Bangle', '説明', 9800, 'ebay', ${hash}, ${JSON.stringify(images)}::jsonb, '{"x":[1,1]}'::jsonb) RETURNING id`,
    );
    await db.execute(
      sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, condition, confidence_flags)
          VALUES (${tenantId}, ${row!.id}, ${hash}, 'Bangle', '<p>x</p>', '[]'::jsonb, '{}'::jsonb, 'USED', '{}'::jsonb)`,
    );
    return { id: row!.id, hash };
  }
  async function state(productId: string) {
    const [p] = await db.execute<{ images: string[]; image_sizes: unknown; content_hash: string }>(
      sql`SELECT images, image_sizes, content_hash FROM product_master WHERE id = ${productId}`,
    );
    const drafts = await db.execute<{ source_content_hash: string }>(sql`SELECT source_content_hash FROM ai_listing_draft WHERE product_id = ${productId}`);
    const changes = await db.execute<{ source: string; actor: string; fields: unknown }>(
      sql`SELECT source, actor, fields FROM product_changes WHERE product_id = ${productId}`,
    );
    return { ...p!, drafts: drafts.map((d) => d.source_content_hash), changes: [...changes] };
  }
  const run = (productId: string, seen: string[], next: string[]) =>
    reorderAppProductPhotos(db, { tenantId, productId, actor: "owner@example.com", seen, next });

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM product_changes WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM ai_listing_draft WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM product_changes WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM ai_listing_draft WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM product_master WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  });

  it("puts the photos in the new order, records it, and keeps the draft current", async () => {
    const p = await product("app-1", P);
    const next = [P[2]!, P[0]!];
    const result = await run(p.id, P, next);
    expect(result.ok).toBe(true);
    const after = await state(p.id);
    const newHash = appProductContentHash({ title: "Bangle", descriptionJa: "説明", priceJpy: 9800, images: next });
    expect(after.images).toEqual(next);
    expect(after.content_hash).toBe(newHash);
    expect(after.image_sizes).toEqual({ x: [1, 1] });
    expect(after.drafts).toEqual([newHash]);
    expect(after.changes).toEqual([{ source: "admin", actor: "owner@example.com", fields: { images: { before: P, after: next } } }]);
  });

  it("changes nothing when the photos changed after the seller looked, or the product is BASE's", async () => {
    const p = await product("app-2", P);
    expect(await run(p.id, [P[0]!, P[1]!], [P[1]!])).toEqual({ ok: false, reason: "changed_meanwhile" });
    const base = await product("base-9", P);
    expect(await run(base.id, P, [P[1]!])).toEqual({ ok: false, reason: "not_app_product" });
    expect(await run(p.id, P, [])).toEqual({ ok: false, reason: "invalid" });
    for (const id of [p.id, base.id]) {
      const s = await state(id);
      expect(s.images).toEqual(P);
      expect(s.changes).toEqual([]);
    }
  });
});
