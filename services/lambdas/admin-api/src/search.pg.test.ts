import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** What a seller types into the search boxes of 商品, 注文, 確認待ち and 在庫 (decision 170). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "seller-search-test";
let db: Database;

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

const GAME = "見本ゲーム６ PS4 ソフト";
const RING = "銀のブレスレット 100%シルバー";
const BOOK = "見本の本 1000円均一";

describe.skipIf(!DATABASE_URL)("searching (real Postgres)", () => {
  let tenant: string;
  const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const clear = async () => {
    for (const t of ["orders", "ai_listing_draft", "audit_log", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function get(path: string, query: Record<string, string>) {
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: query, headers: { authorization: `Bearer ${tenant}` }, requestContext: { http: { method: "GET", path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body ?? "{}");
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubGlobal("fetch", async () => {
      throw new Error("no outside calls in this test");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await clear();
    tenant = await one(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`);
    for (const [n, title, titleEn] of [[1, GAME, "Sample Game 6"], [2, RING, "Silver Bracelet"], [3, BOOK, "Sample Book"]] as const) {
      const id = await one(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status) VALUES (${tenant}, ${`base-10000000${n}`}, 'base', ${title}, 1000, 'h', 'ai_generated') RETURNING id`);
      await db.execute(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at, sale_price_jpy) VALUES (${tenant}, ${id}, 'base', ${`ORDER_${n}A`}, 1, 'PAID', now(), 1000)`);
      await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition)
        VALUES (${tenant}, ${id}, 'h', ${titleEn}, '<p>x</p>', '[]', '{}', '[]', 'NEW')`);
    }
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  const screens: Array<[string, (q: string) => Promise<string[]>]> = [
    ["商品", async (q) => (await get("/admin/products/list", { view: "catalog", q })).products.map((p: { title: string }) => p.title)],
    ["注文", async (q) => (await get("/admin/orders", { q })).orders.map((o: { product: { title: string } }) => o.product.title)],
    ["確認待ち", async (q) => (await get("/admin/drafts", { q })).drafts.map((d: { title: string }) => d.title)],
  ];
  const cases: Array<[string, string, string[]]> = [
    ["a part of the name", "ソフト", [GAME]],
    ["wide letters", "ＰＳ４", [GAME]],
    ["a half-width digit for a wide one in the name", "ゲーム6", [GAME]],
    ["small letters", "ps4", [GAME]],
    ["half-width kana", "ﾌﾞﾚｽﾚｯﾄ", [RING]],
    ["hiragana for katakana", "ぶれすれっと", [RING]],
    ["two words in any order", "ソフト 見本", [GAME]],
    ["two words with the wide space of a Japanese keyboard", "見本　均一", [BOOK]],
    ["two words of which one is nowhere", "見本 時計", []],
    ["a product number", "BASE-100000002", [RING]],
    ["a % as a % and not as anything", "100%", [RING]],
    ["only a %", "%", [RING]],
    ["a _ as a _ and not as any letter", "base_100000001", []],
    ["a backslash", "\\", []],
    ["only spaces", " 　 ", [BOOK, GAME, RING]],
  ];
  describe.each(screens)("%s", (_, search) => {
    it.each(cases)("finds %s: %s", async (_name, q, expected) => {
      expect((await search(q)).sort()).toEqual([...expected].sort());
    });
  });

  it("finds an order by its number, and by its number and the product together", async () => {
    const [, search] = screens[1]!;
    expect(await search("order_2a")).toEqual([RING]);
    expect(await search("ORDER_2A 銀")).toEqual([RING]);
    expect(await search("ORDER_2A 見本")).toEqual([]);
  });

  it("finds a draft by its English name", async () => {
    expect(await screens[2]![1]("bracelet silver")).toEqual([RING]);
  });
});
