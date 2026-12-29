import { contentHash } from "@ai-ec/core";
import { createDbClient } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "live-details-pg-test";
let db: ReturnType<typeof createDbClient>;
const enqueue = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@ai-ec/lambda-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  getQueueUrls: () => ({ ebaySync: "ebay-sync" }),
  enqueue: (...args: unknown[]) => enqueue(...args),
  getAppCredentials: async () => ({}),
  createEbayAdapter: () => ({
    getApplicationAccessToken: async () => "app",
    getRequiredItemAspects: async () => ["Brand", "Type"],
    getConditionPolicies: async () => [{ conditionId: "1000", needsDetails: false }, { conditionId: "3000", needsDetails: false }],
  }),
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

/** A category of this test alone: the kept answers are shared by every test on the database. */
const CATEGORY = "990000178";

describe.skipIf(!DATABASE_URL)("details of a listing on eBay (real Postgres)", () => {
  let tenant: string;
  let product: string;
  const one = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query))[0]!;
  const clear = async () => {
    for (const t of ["channel_listings", "ai_listing_draft", "audit_log", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key LIKE ${`%${CATEGORY}%`}`);
  };
  async function change(body: unknown, asTenant = tenant) {
    const path = `/admin/products/${product}/live-details`;
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: {}, headers: { authorization: `Bearer ${asTenant}` }, body: JSON.stringify(body), requestContext: { http: { method: "POST", path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    return { status: res.statusCode, body: JSON.parse(res.body ?? "{}") };
  }
  const saved = () =>
    one<{ specs: Record<string, string>; condition: string; html: string; own: Record<string, string> }>(
      sql`SELECT d.item_specifics AS specs, d.condition, d.description_html_en AS html, p.merchant_aspects AS own FROM ai_listing_draft d JOIN product_master p ON p.id = d.product_id WHERE d.product_id = ${product}`,
    );

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    await clear();
    enqueue.mockClear();
    const hash = contentHash({ title: "見本の腕輪", descriptionHtml: "見本です。", images: [], priceJpy: 10000 });
    tenant = (await one<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`)).id;
    product = (await one<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', '見本の腕輪', '見本です。', 10000, ${hash}, 'active') RETURNING id`)).id;
    await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, source_price_jpy, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition)
      VALUES (${tenant}, ${product}, ${hash}, 10000, 'Silver Bracelet', '<ul><li>Material: Silver</li></ul>', ${JSON.stringify([{ ebayCategoryId: CATEGORY, label: "Bracelets" }])}::jsonb, '{"Material":"Silver","Type":"Bracelet"}'::jsonb, '{}', 'USED_EXCELLENT')`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) VALUES (${tenant}, ${product}, 'ebay', 'base-100000001', 'published')`);
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("are saved and sent there in one update", async () => {
    const res = await change({ itemSpecifics: { Material: "Gold" }, condition: "NEW" });
    expect([res.status, res.body.itemSpecifics.Material, res.body.condition, res.body.stillInText]).toEqual([202, "Gold", "NEW", ["Silver"]]);
    const now = await saved();
    expect([now.specs.Material, now.condition, now.own.Material]).toEqual(["Gold", "NEW", "Gold"]);
    expect(now.html).toContain("Material: Gold");
    // The screen goes on from this text: the old one, edited, would send "Silver" back.
    expect(res.body.descriptionHtmlEn).toBe(now.html);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith("ebay-sync", { type: "ebay_update", tenantId: tenant, productId: product }, expect.any(String));
  });

  it("answers the description as it was saved, whichever of the two changed", async () => {
    await db.execute(sql`UPDATE ai_listing_draft SET description_html_en = '<ul><li>Material: Silver</li><li>Condition: Used - Excellent</li></ul>' WHERE product_id = ${product}`);
    for (const body of [{ condition: "NEW" }, { itemSpecifics: { Material: "Gold" } }]) {
      const res = await change(body);
      expect([res.status, res.body.descriptionHtmlEn]).toEqual([202, (await saved()).html]);
    }
  });

  it("are neither saved nor sent when eBay would refuse any of them", async () => {
    const before = await saved();
    const empty = await change({ itemSpecifics: { Type: "", Material: "Gold" } });
    expect([empty.status, empty.body.missing]).toEqual([409, ["Type"]]);
    const condition = await change({ itemSpecifics: { Material: "Gold" }, condition: "FOR_PARTS_OR_NOT_WORKING" });
    expect([condition.status, condition.body.error]).toEqual([409, "condition_not_allowed"]);
    expect(condition.body.allowed.length).toBeGreaterThan(0);
    for (const body of [{}, { itemSpecifics: { Material: " Silver " } }, { condition: "GOOD" }, { itemSpecifics: ["Gold"] }]) expect((await change(body)).status, JSON.stringify(body)).toBe(400);
    expect(await saved()).toEqual(before);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("are not this route's to change when the listing has ended, or is another shop's", async () => {
    const other = (await one<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`)).id;
    expect((await change({ condition: "NEW" }, other)).body.error).toBe("not_on_ebay");
    await db.execute(sql`UPDATE channel_listings SET status = 'delisted' WHERE product_id = ${product}`);
    expect((await change({ condition: "NEW" })).body.error).toBe("not_on_ebay");
    expect(enqueue).not.toHaveBeenCalled();
  });
});
