import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Orders sold before their purchase cost was entered: said to be so, and the cost can be added (decision 165). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "order-cost-test";
let db: Database;

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("an order without a purchase cost (real Postgres)", () => {
  let tenant: string;
  let product: string;
  const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const clear = async () => {
    for (const t of ["orders", "audit_log", "ai_listing_draft", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function call(method: string, path: string, body?: unknown, query: Record<string, string> = {}) {
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: query, body: body === undefined ? undefined : JSON.stringify(body), headers: { authorization: `Bearer ${tenant}` }, requestContext: { http: { method, path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    return { status: res.statusCode!, body: JSON.parse(res.body ?? "{}") };
  }
  const order = (name: string, cost: number | null, more: { status?: string; quantity?: number } = {}) =>
    one(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at, sale_price_jpy, cost_jpy)
      VALUES (${tenant}, ${product}, 'base', ${name}, ${more.quantity ?? 1}, ${more.status ?? "PAID"}, now() - interval '1 minute', 10000, ${cost}) RETURNING id`);
  const list = async (query: Record<string, string> = {}) => {
    const { body } = await call("GET", "/admin/orders", undefined, query);
    return { avg: body.avgProfitMarginBasisPoints as number | null, by: Object.fromEntries(body.orders.map((o: { externalOrderId: string }) => [o.externalOrderId, o])) };
  };
  let ids: Record<string, string>;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubGlobal("fetch", async () => {
      throw new Error("no outside calls in this test");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  beforeEach(async () => {
    await clear();
    tenant = await one(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`);
    product = await one(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenant}, 'base-100000001', 'base', '見本', 10000, 'h') RETURNING id`);
    ids = {
      known: await order("known", 6000),
      free: await order("free", 0),
      unknown: await order("unknown", null, { quantity: 2 }),
      cancelled: await order("cancelled", null, { status: "CANCELLED" }),
    };
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("is marked, has no profit rate, and does not make the others look bad", async () => {
    await db.execute(sql`DELETE FROM orders WHERE id = ${ids.free!}`);
    const { avg, by } = await list();
    expect(by.unknown.profit).toMatchObject({ costMissing: true, profitMarginBasisPoints: null });
    // 40% is this shop's only known rate. With the unknown one taken as 100% it was "below average".
    expect(by.known).toMatchObject({ belowAverageMargin: false, profit: { costMissing: false, profitMarginBasisPoints: 4000 } });
    expect(avg).toBe(4000);
    // Never sold: nothing is missing.
    expect(by.cancelled.profit.costMissing).toBe(false);
  });

  it("keeps a cost of 0 yen apart from an unknown one, also in the list of what is missing", async () => {
    expect((await list()).by.free.profit).toMatchObject({ costMissing: false, profitMarginBasisPoints: 10000 });
    expect(Object.keys((await list({ profitStatus: "cost_missing" })).by)).toEqual(["unknown"]);
  });

  it("is counted next to every total it is in", async () => {
    expect((await call("GET", "/admin/orders/summary")).body.costMissingOrders).toEqual({ last24h: 1, range: 1 });
    expect((await call("GET", "/admin/analytics/summary")).body.costMissingOrders).toMatchObject({ range: 1 });
    expect((await call("GET", "/admin/analytics/products")).body.products).toEqual([expect.objectContaining({ orderCount: 3, costMissingOrders: 1 })]);
    expect((await call("GET", "/admin/commerce-dashboard")).body.products).toEqual([expect.objectContaining({ costMissingOrders: 1 })]);
  });

  it("takes the cost per item, and a profit already confirmed without it is worked out again", async () => {
    await call("POST", `/admin/orders/${ids.unknown}/finalize-profit`);
    const before = (await list()).by.unknown;
    expect(before.profit).toMatchObject({ finalized: true, costMissing: true, profitMarginBasisPoints: null });
    expect(await call("POST", `/admin/orders/${ids.unknown}/cost`, { costJpy: 3000 })).toMatchObject({ status: 200, body: { costJpy: 3000 } });
    const after = (await list()).by.unknown;
    // 10,000 yen for two, bought at 3,000 each.
    expect(after).toMatchObject({ costJpy: 3000, profitFinalizedAt: null, profit: { finalized: false, costMissing: false, profitMarginBasisPoints: 4000 } });
    expect((await call("GET", "/admin/orders/summary")).body.costMissingOrders).toEqual({ last24h: 0, range: 0 });
    const [log] = await db.execute<{ before: unknown; after: unknown }>(sql`SELECT before, after FROM audit_log WHERE tenant_id = ${tenant} AND action = 'order_cost_changed'`);
    expect(log).toEqual({ before: { costJpy: null }, after: { costJpy: 3000 } });
  });

  it("leaves a confirmed profit alone when the same cost is saved again, and can go back to unknown", async () => {
    await call("POST", `/admin/orders/${ids.known}/finalize-profit`);
    await call("POST", `/admin/orders/${ids.known}/cost`, { costJpy: 6000 });
    expect((await list()).by.known.profit.finalized).toBe(true);
    await call("POST", `/admin/orders/${ids.known}/cost`, { costJpy: null });
    expect((await list()).by.known.profit).toMatchObject({ finalized: false, costMissing: true });
  });

  it("refuses what is no amount", async () => {
    for (const costJpy of [-1, "3000", undefined, 3_000_000_000]) {
      expect((await call("POST", `/admin/orders/${ids.unknown}/cost`, { costJpy })).status, String(costJpy)).toBe(400);
    }
    expect((await list()).by.unknown.costJpy).toBeNull();
  });

  const saved = async (id: string) => (await db.execute<Record<string, unknown>>(sql`SELECT status, return_amount_usd_cents AS back, shipping_cost_jpy AS ship, ebay_fee_usd_cents AS fee FROM orders WHERE id = ${id}`))[0];

  // The screen stops these; the API called directly must as well: a cost below 0 counted as profit.
  it.each([-1, 99_999_999_999, "500", null, true, [1]])("changes nothing when an amount sent with the status is %j", async (odd) => {
    for (const key of ["shippingCostJpy", "returnAmountUsdCents", "ebayFeeUsdCents"]) {
      const res = await call("POST", `/admin/orders/${ids.known}/status`, { status: "ALLOCATED", extra: { shippingCostJpy: 800, [key]: odd } });
      expect(res).toMatchObject({ status: 400, body: { error: "invalid_amount", message: expect.stringContaining("0以上") } });
    }
    expect(await saved(ids.known!)).toEqual({ status: "PAID", back: null, ship: null, fee: null });
  });

  it("keeps the amounts sent with the status, 0 included, and lets other names be", async () => {
    const res = await call("POST", `/admin/orders/${ids.known}/status`, { status: "ALLOCATED", extra: { shippingCostJpy: 800, ebayFeeUsdCents: 0, status: "REFUNDED", quantity: -5 } });
    expect(res.status).toBe(200);
    expect(await saved(ids.known!)).toEqual({ status: "ALLOCATED", back: null, ship: 800, fee: 0 });
    expect((await call("POST", `/admin/orders/${ids.free}/status`, { status: "ALLOCATED" })).status).toBe(200);
  });

  it("takes out a character no text can hold, and leaves one only written about", async () => {
    await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, condition, confidence_flags) VALUES (${tenant}, ${product}, 'h', 'x', 'x', '[]'::jsonb, '{}'::jsonb, 'NEW', '{}'::jsonb)`);
    const res = await call("POST", `/admin/products/${product}/draft-notes`, { internalNotes: "箱\u0000あり \\u0000" });
    expect(res.status).toBe(200);
    expect((await db.execute<{ n: string }>(sql`SELECT internal_notes AS n FROM ai_listing_draft WHERE tenant_id = ${tenant}`))[0]!.n).toBe("箱あり \\u0000");
  });
});
