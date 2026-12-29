import type { ExternalProduct } from "@ai-ec/core";
import { createDbClient, saveListingTemplate, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addProductToBase, addProductToEbay } from "./cross-list.js";
import { inTurn, ProductBusyError } from "./in-turn.js";
import type { BaseShop } from "./new-listing.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "cross-list-test";
const EBAY_PHOTO = (n: number) => `https://i.ebayimg.com/images/g/p${n}/s-l1600.jpg`;

class FakeBase implements BaseShop {
  items = new Map<string, { title: string; detail: string; price: number; stock: number; identifier: string; visible: 0 | 1; images: string[] }>();
  calls: string[] = [];
  nextId = 700_000;
  failImage: number | null = null;
  async addItem(fields: { title: string; detail: string; price: number; stock: number; identifier: string; visible: 0 | 1 }) {
    this.calls.push("add");
    const id = String(this.nextId++);
    this.items.set(id, { ...fields, images: [] });
    return id;
  }
  async addImage(itemId: string, imageNo: number, imageUrl: string) {
    if (this.failImage === imageNo) throw new Error('BASE API error 400: {"error":"invalid_image","error_description":"画像を取得できませんでした。"}');
    this.calls.push(`image${imageNo}`);
    this.items.get(itemId)!.images[imageNo - 1] = imageUrl;
  }
  async showItem(itemId: string, stock?: number) {
    this.calls.push(`show(stock ${stock})`);
    const item = this.items.get(itemId)!;
    item.visible = 1;
    if (stock !== undefined) item.stock = stock;
  }
  async findItemIdByIdentifier(identifier: string) {
    this.calls.push("find");
    for (const [id, item] of this.items) if (item.identifier === identifier) return id;
    return null;
  }
  async getItem(itemId: string): Promise<ExternalProduct | null> {
    this.calls.push("get");
    const item = this.items.get(itemId);
    return item ? { externalId: itemId, title: item.title, descriptionHtml: item.detail, priceJpy: item.price, quantity: item.stock, images: item.images, updatedAt: new Date() } : null;
  }
}

describe.skipIf(!DATABASE_URL)("途中から一括で連携 (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenantId: string;
  let base: FakeBase;
  let budget: number;

  const baseDeps = () => ({ db, tenantId, withBase: <T>(fn: (shop: BaseShop) => Promise<T>) => fn(base), canCall: (n: number) => budget >= n && ((budget -= 1), true) });

  async function product(sku: string, opts: { images?: string[]; quantity?: number; source?: string } = {}): Promise<string> {
    const source = opts.source ?? (sku.startsWith("base-") ? "base" : "ebay");
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, images, status, content_hash)
          VALUES (${tenantId}, ${sku}, ${source}, 'ベルトモチーフ バングル', ${"ベルトのデザインのバングルです。\n\n【商品の状態】やや傷や汚れあり"}, 9800, ${JSON.stringify(opts.images ?? [EBAY_PHOTO(1), EBAY_PHOTO(2), EBAY_PHOTO(3)])}::jsonb, 'draft', 'h') RETURNING id`,
    );
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity, version, sold_out) VALUES (${tenantId}, ${row!.id}, ${opts.quantity ?? 2}, 0, false)`);
    return row!.id;
  }

  async function baseListing(productId: string) {
    const [row] = await db.execute<{ status: string; external_id: string | null; last_error: string | null }>(
      sql`SELECT status, external_id, last_error FROM channel_listings WHERE product_id = ${productId} AND channel = 'base'`,
    );
    return row ?? null;
  }

  const scoped = () => sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
  async function clean() {
    for (const table of ["idempotency_keys", "listing_holds", "ai_listing_draft", "channel_listings", "inventory_master", "listing_templates", "new_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped()}`);
    }
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    base = new FakeBase();
    budget = Infinity;
    await clean();
  });
  afterAll(async () => {
    if (!db) return;
    await clean();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("eBay → BASE: hidden item with the shop's template, the product's photos in order, then shown with the stock", async () => {
    await saveListingTemplate(db, tenantId, "base", "", "【発送】3日以内に発送します。");
    const id = await product("app-NL0123456789ABCDEF", { quantity: 2 });
    expect(await addProductToBase(baseDeps(), id)).toEqual({ status: "published" });
    expect(base.calls).toEqual(["find", "add", "image1", "image2", "image3", "show(stock 2)"]);
    const [itemId, item] = [...base.items.entries()][0]!;
    expect(item).toMatchObject({
      title: "ベルトモチーフ バングル",
      price: 9800,
      identifier: "NL0123456789ABCDEF",
      visible: 1,
      stock: 2,
      images: [EBAY_PHOTO(1), EBAY_PHOTO(2), EBAY_PHOTO(3)],
    });
    expect(item.detail).toBe("ベルトのデザインのバングルです。\n\n【商品の状態】やや傷や汚れあり\n\n【発送】3日以内に発送します。");
    expect(await baseListing(id)).toMatchObject({ status: "published", external_id: itemId });

    // Again: nothing more happens.
    base.calls = [];
    expect(await addProductToBase(baseDeps(), id)).toEqual({ status: "published" });
    expect(base.calls).toEqual([]);
  });

  it("pressed twice at the same moment: one item on BASE", async () => {
    const id = await product("app-NL0123456789ABCDEF");
    const slow = Object.assign(new FakeBase(), { items: base.items });
    slow.findItemIdByIdentifier = async (identifier) => {
      const found = await base.findItemIdByIdentifier(identifier);
      await new Promise((r) => setTimeout(r, 40));
      return found;
    };
    const press = () => inTurn(db, tenantId, id, () => addProductToBase({ ...baseDeps(), withBase: (fn) => fn(slow) }, id));
    const results = await Promise.allSettled([press(), press(), press()]);
    expect(base.items.size).toBe(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []))).toEqual([expect.any(ProductBusyError), expect.any(ProductBusyError)]);
    // Not locked for good: pressing again answers that it is done.
    expect(await press()).toEqual({ status: "published" });
  });

  it("carries on where it stopped: the same item, only the photos it lacks", async () => {
    const id = await product("app-NL00000000000000AA");
    budget = 3; // find (counted as 2), two photos
    expect(await addProductToBase(baseDeps(), id)).toEqual({ status: "continuing", imagesAdded: 2, photoCount: 3 });
    budget = Infinity;
    base.calls = [];
    expect(await addProductToBase(baseDeps(), id)).toEqual({ status: "published" });
    expect(base.calls).toEqual(["find", "get", "image3", "show(stock 2)"]);
    expect(base.items.size).toBe(1);
  });

  it("a BASE refusal is recorded on the product's BASE row with BASE's own words; trying again reuses the item", async () => {
    const id = await product("app-NL00000000000000BB");
    base.failImage = 2;
    await expect(addProductToBase(baseDeps(), id)).rejects.toMatchObject({ code: "base_failed", message: expect.stringContaining("画像を取得できませんでした") });
    expect(await baseListing(id)).toMatchObject({ status: "failed", last_error: expect.stringContaining("画像を取得できませんでした") });
    base.failImage = null;
    expect(await addProductToBase(baseDeps(), id)).toEqual({ status: "published" });
    expect(base.items.size).toBe(1);
  });

  it("only products made here for eBay: not BASE's own, not ones without Japanese or photos", async () => {
    await expect(addProductToBase(baseDeps(), await product("base-1"))).rejects.toMatchObject({ code: "not_applicable" });
    await expect(addProductToBase(baseDeps(), await product("v1|123", { source: "ebay" }))).rejects.toMatchObject({
      code: "not_applicable",
      message: expect.stringContaining("日本語"),
    });
    await expect(addProductToBase(baseDeps(), await product("app-NL00000000000000CC", { images: [] }))).rejects.toMatchObject({ code: "not_applicable" });
    expect(base.calls).toEqual([]);
  });

  it("BASE → eBay: asks for the draft only when there is none; says when it is ready, held or already listed", async () => {
    const requested: string[] = [];
    let connected = true;
    const ebayDeps = () => ({ db, tenantId, ebayConnected: async () => connected, baseItem: async (sku: string) => (sku === "base-15" ? ("variations" as const) : sku === "base-10" ? null : ("ok" as const)), requestDraft: async (p: string) => void requested.push(p) });

    const fresh = await product("base-10");
    expect(await addProductToEbay(ebayDeps(), fresh)).toEqual({ status: "drafting" });
    expect(requested).toEqual([fresh]);

    const drafted = await product("base-11");
    await db.execute(
      sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, seo_keywords, condition, confidence_flags, needs_human_review, review_notes)
          VALUES (${tenantId}, ${drafted}, 'h', 'Bangle', '<p>x</p>', '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, 'Used', '{}'::jsonb, false, '[]'::jsonb)`,
    );
    expect(await addProductToEbay(ebayDeps(), drafted)).toEqual({ status: "ready" });
    // Asked for the English itself: one written for an older text is made again, a current one is not.
    await db.execute(sql`UPDATE product_master SET content_hash = 'newer' WHERE id = ${drafted}`);
    expect(await addProductToEbay({ ...ebayDeps(), redraftStale: true }, drafted)).toEqual({ status: "drafting" });
    expect(requested.splice(1)).toEqual([drafted]);
    await db.execute(sql`UPDATE product_master SET content_hash = 'h' WHERE id = ${drafted}`);
    expect(await addProductToEbay({ ...ebayDeps(), redraftStale: true }, drafted)).toEqual({ status: "ready" });

    const held = await product("base-12");
    await db.execute(sql`INSERT INTO listing_holds (tenant_id, product_id, content_hash, gaps, missing_aspects, reason) VALUES (${tenantId}, ${held}, 'h', '["ambiguous_condition"]'::jsonb, '[]'::jsonb, 'needs_merchant')`);
    expect(await addProductToEbay(ebayDeps(), held)).toEqual({ status: "held" });

    const listed = await product("base-13");
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${tenantId}, ${listed}, 'ebay', 'published', 'e1')`);
    expect(await addProductToEbay(ebayDeps(), listed)).toEqual({ status: "published" });

    await expect(addProductToEbay(ebayDeps(), await product("app-NL00000000000000DD"))).rejects.toMatchObject({ code: "not_applicable" });
    await expect(addProductToEbay(ebayDeps(), await product("base-15"))).rejects.toMatchObject({ code: "has_variations", message: expect.stringContaining("サイズや色") });
    connected = false;
    await expect(addProductToEbay(ebayDeps(), await product("base-14"))).rejects.toMatchObject({ code: "ebay_not_connected" });
    expect(requested).toEqual([fresh]);
  });
});
