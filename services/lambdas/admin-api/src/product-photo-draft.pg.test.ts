import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { productDraftNotes, productPhotoDraftInput } from "./product-photo-draft.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-photo-draft-test";
const BASE_PHOTO = (n: number) => `https://base-ec2.akamaized.net/images/item/origin/abc${n}.jpg`;
const EBAY_PHOTO = (n: number) => `https://i.ebayimg.com/images/g/x${n}/s-l1600.jpg`;

describe("productDraftNotes", () => {
  it("sends what the seller already wrote, with their extra words first", () => {
    expect(productDraftNotes({ title: " バングル ", descriptionJa: "ベルトのデザイン。\n・素材: 925" }, "SV925の刻印あり")).toBe(
      "わかっていること: SV925の刻印あり\n今の商品名: バングル\n今の説明:\nベルトのデザイン。\n・素材: 925",
    );
    expect(productDraftNotes({ title: "バングル", descriptionJa: "" }, "")).toBe("今の商品名: バングル");
  });
});

describe.skipIf(!DATABASE_URL)("写真から下書き on the product page (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let baseCalls: string[];

  const deps = (t = tenantId) => ({
    db,
    tenantId: t,
    baseItemImages: async (itemId: string) => {
      baseCalls.push(itemId);
      return [BASE_PHOTO(7), BASE_PHOTO(8)];
    },
  });

  async function product(sku: string, images: string[], baseItemId?: string): Promise<string> {
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, images, status, content_hash)
          VALUES (${tenantId}, ${sku}, ${sku.startsWith("app-") ? "ebay" : "base"}, 'バングル', '細かい傷があります。', 9800, ${JSON.stringify(images)}::jsonb, 'draft', 'h') RETURNING id`,
    );
    if (baseItemId) {
      await db.execute(
        sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${tenantId}, ${row!.id}, 'base', 'published', ${baseItemId})`,
      );
    }
    return row!.id;
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    baseCalls = [];
    for (const table of ["channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("a BASE product: its own BASE photos (first six), with what is already written, and no BASE call", async () => {
    const id = await product("base-1", [1, 2, 3, 4, 5, 6, 7].map(BASE_PHOTO));
    const input = await productPhotoDraftInput(deps(), id, " SV925 ");
    expect(input.photoUrls).toEqual([1, 2, 3, 4, 5, 6].map(BASE_PHOTO));
    expect(input.sellerNotes).toBe("わかっていること: SV925\n今の商品名: バングル\n今の説明:\n細かい傷があります。");
    expect(baseCalls).toEqual([]);
  });

  it("made here and listed on BASE: the photos BASE keeps, not eBay's", async () => {
    const id = await product("app-NL1", [EBAY_PHOTO(1), EBAY_PHOTO(2)], "170504351");
    const input = await productPhotoDraftInput(deps(), id, null);
    expect(input.photoUrls).toEqual([BASE_PHOTO(7), BASE_PHOTO(8)]);
    expect(baseCalls).toEqual(["170504351"]);
  });

  it("photos only on eBay are not sent; another shop's product, long notes and no photos are refused", async () => {
    const ebayOnly = await product("app-NL2", [EBAY_PHOTO(1)]);
    await expect(productPhotoDraftInput(deps(), ebayOnly, "")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("eBay にだけ") });
    await expect(productPhotoDraftInput(deps(otherTenantId), ebayOnly, "")).rejects.toMatchObject({ status: 404 });
    await expect(productPhotoDraftInput(deps(), ebayOnly, "あ".repeat(501))).rejects.toMatchObject({ status: 400 });
    const none = await product("base-2", []);
    await expect(productPhotoDraftInput(deps(), none, "")).rejects.toMatchObject({ status: 409, message: "この商品には写真がありません。" });
    expect(baseCalls).toEqual([]);
  });
});
