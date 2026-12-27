import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** The totals of the 注文 page are those of the days chosen there (decision 171). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "order-range-test";
let db: Database;

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("the totals of the orders page (real Postgres)", () => {
  let tenant: string;
  const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const clear = async () => {
    for (const t of ["orders", "audit_log", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function get(path: string, query: Record<string, string>) {
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: query, headers: { authorization: `Bearer ${tenant}` }, requestContext: { http: { method: "GET", path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body ?? "{}");
  }
  const counted = (s: { trend: Array<{ date: string; orderCount: number }> }) => s.trend.filter((d) => d.orderCount > 0).map((d) => [d.date, d.orderCount]);

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubGlobal("fetch", async () => {
      throw new Error("no outside calls in this test");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await clear();
    tenant = await one(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`);
    const product = await one(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenant}, 'base-100000001', 'base', '見本', 1000, 'h') RETURNING id`);
    for (const [name, placedAt, status, returnedAt] of [
      ["spring", "2026-04-10T03:00:00Z", "PAID", null],
      ["october", "2026-10-31T14:59:00Z", "PAID", null], // 10/31 23:59 in Japan
      ["november", "2026-10-31T15:00:00Z", "PAID", null], // 11/1 00:00
      ["november-end", "2026-11-30T14:59:00Z", "PAID", null], // 11/30 23:59
      ["december", "2026-11-30T15:00:00Z", "PAID", null], // 12/1 00:00
      ["sent-back", "2026-08-01T03:00:00Z", "RETURN_REQUESTED", "2026-12-27T02:00:00Z"],
    ] as const) {
      await db.execute(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at, sale_price_jpy, return_requested_at)
        VALUES (${tenant}, ${product}, 'base', ${name}, 1, ${status}, ${placedAt}, 1000, ${returnedAt})`);
    }
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-27T04:00:00Z") });
  });
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("are of November when November is chosen, like the list", async () => {
    const chosen = { from: "2026-11-01", to: "2026-11-30" };
    const summary = await get("/admin/orders/summary", chosen);
    expect(counted(summary)).toEqual([["2026-11-01", 1], ["2026-11-30", 1]]);
    expect(summary).toMatchObject({ from: "2026-11-01", to: "2026-11-30", days: 30, shortened: false, costMissingOrders: { range: 2 } });
    expect(summary.channelBreakdown.base.revenueJpy).toBe(2000);
    expect((await get("/admin/orders", { ...chosen, profitStatus: "cost_missing" })).total).toBe(2);
  });

  it("say so when a period is too long for the charts, and still count every order without a cost in it", async () => {
    const chosen = { from: "2026-01-01", to: "2026-12-27" };
    const summary = await get("/admin/orders/summary", chosen);
    expect(summary).toMatchObject({ from: "2026-09-29", to: "2026-12-27", days: 90, shortened: true });
    expect(counted(summary).map(([, n]) => n)).toEqual([1, 1, 1, 1]);
    const listed = (await get("/admin/orders", { ...chosen, profitStatus: "cost_missing" })).total;
    expect([summary.costMissingOrders.range, listed]).toEqual([6, 6]);
  });

  it("count a return asked for today of an order placed long ago, whatever days are chosen", async () => {
    for (const chosen of [{}, { from: "2026-11-01", to: "2026-11-30" }] as Array<Record<string, string>>) {
      const summary = await get("/admin/orders/summary", chosen);
      expect(summary.kpi.returnCount).toEqual({ value: 1, deltaAbs: 1 });
      // It is not an order of today.
      expect(summary.kpi.orderCount.value).toBe(0);
    }
  });
});
