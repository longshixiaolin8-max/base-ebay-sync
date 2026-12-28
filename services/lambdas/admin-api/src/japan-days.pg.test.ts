import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** Sales are counted by the day and month in Japan (decision 167): here it is 10:00 on New Year's Day there, still 2026 in UTC for an hour of sales. */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "japan-days-test";
let db: Database;

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("sales on New Year's Day in Japan (real Postgres)", () => {
  let tenant: string;
  let rate: number;
  const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const clear = async () => {
    for (const t of ["orders", "ai_listing_draft", "audit_log", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function get(path: string, query: Record<string, string> = {}) {
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: query, headers: { authorization: `Bearer ${tenant}` }, requestContext: { http: { method: "GET", path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body ?? "{}");
  }
  /** Yen to the nearest hundred: the figures go through US cents. */
  const about = (yen: number) => Math.round(yen / 100) * 100;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubGlobal("fetch", async () => {
      throw new Error("no outside calls in this test");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await clear();
    tenant = await one(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`);
    const product = await one(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', '見本', 10000, 'h', 'ai_generated') RETURNING id`);
    for (const [name, placedAt, yen] of [
      ["new-year", "2026-12-31T16:00:00Z", 1000], // 1/1 01:00 in Japan
      ["new-years-eve", "2026-12-31T14:00:00Z", 20000], // 12/31 23:00
      ["november", "2026-10-31T16:00:00Z", 300000], // 11/1 01:00
      ["october", "2026-10-10T03:00:00Z", 4000000],
    ] as const) {
      await db.execute(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at, sale_price_jpy, cost_jpy)
        VALUES (${tenant}, ${product}, 'base', ${name}, 1, 'PAID', ${placedAt}, ${yen}, 0)`);
    }
    await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition, created_at)
      VALUES (${tenant}, ${product}, 'h', 'Sample', '<p>Sample</p>', '[]', '{}', '[]', 'NEW', '2026-12-31T16:00:00Z')`);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T01:00:00Z") });
    rate = (await get("/admin/orders")).usdPerJpy;
  });
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("belong to today and this month on the home screen", async () => {
    const home = await get("/admin/dashboard/summary");
    const yen = (cents: number) => about(cents / 100 / rate);
    expect([yen(home.currentMonth.revenueUsdCents), yen(home.previousMonth.revenueUsdCents)]).toEqual([1000, 20000]);
    expect(home.trend).toHaveLength(14);
    expect(home.trend.slice(-2).map((d: { date: string; channelRevenueUsdCents: { base?: number } }) => [d.date, yen(d.channelRevenueUsdCents.base ?? 0)])).toEqual([["2026-12-31", 20000], ["2027-01-01", 1000]]);
  });

  it("belong to them in the analysis, where the last four months are all there", async () => {
    const daily = await get("/admin/analytics/summary", { days: "7" });
    expect(about(daily.kpi.monthlyRevenueJpy.value)).toBe(1000);
    expect(daily.trend.map((d: { period: string; totalRevenueJpy: number }) => [d.period, about(d.totalRevenueJpy)])).toEqual([
      ["2026-12-26", 0], ["2026-12-27", 0], ["2026-12-28", 0], ["2026-12-29", 0], ["2026-12-30", 0], ["2026-12-31", 20000], ["2027-01-01", 1000],
    ]);
    expect(daily.channelByMonth.map((m: { month: string; baseRevenueJpy: number }) => [m.month, about(m.baseRevenueJpy)])).toEqual([["10月", 4000000], ["11月", 300000], ["12月", 20000], ["1月", 1000]]);
    expect(daily.turnoverHeatmap.weeks.at(-1)).toBe("12-26");
    // The four months are for that chart alone: the chosen period stays what it is.
    expect(about(daily.profitWaterfall.revenueJpy)).toBe(21000);
    // Nobody entered a fee for the two orders: said to be missing, not ¥0.
    expect([daily.profitWaterfall.feesJpy, daily.feesMissingOrders]).toEqual([0, 2]);

    const monthly = await get("/admin/analytics/summary", { days: "60", granularity: "monthly" });
    expect(monthly.trend.map((d: { period: string; totalRevenueJpy: number }) => [d.period, about(d.totalRevenueJpy)])).toEqual([["2026/12", 20000], ["2027/1", 1000]]);
  });

  it("belong to them in the order figures and in a list of one day", async () => {
    const summary = await get("/admin/orders/summary", { days: "2" });
    expect(summary.trend.map((d: { date: string; baseRevenueJpy: number }) => [d.date, about(d.baseRevenueJpy)])).toEqual([["2026-12-31", 20000], ["2027-01-01", 1000]]);
    const names = async (query: Record<string, string>) => (await get("/admin/orders", query)).orders.map((o: { externalOrderId: string }) => o.externalOrderId);
    expect(await names({ from: "2027-01-01", to: "2027-01-01" })).toEqual(["new-year"]);
    expect(await names({ from: "2026-12-31", to: "2026-12-31" })).toEqual(["new-years-eve"]);
    expect(await names({ from: "2026-11-01", to: "2026-11-30" })).toEqual(["november"]);
  });

  it("are how the listing texts are searched, the last day to its end", async () => {
    const found = async (query: Record<string, string>) => (await get("/admin/drafts", query)).drafts.length;
    expect(await found({ from: "2027-01-01", to: "2027-01-01" })).toBe(1);
    expect(await found({ to: "2026-12-31" })).toBe(0);
    expect(await found({ from: "2027-01-02" })).toBe(0);
  });

  it("have no rate of change against a month that lost money: from a loss to a profit is not a fall", async () => {
    await db.execute(sql`UPDATE orders SET cost_jpy = 23000 WHERE tenant_id = ${tenant} AND external_order_id = 'new-years-eve'`);
    const { kpi } = await get("/admin/analytics/summary");
    expect(about(kpi.monthlyProfitJpy.value)).toBe(1000);
    expect(kpi.monthlyProfitJpy.deltaPct).toBeNull();
    expect(kpi.monthlyRevenueJpy.deltaPct).toBeCloseTo(-95, 0);
  });
});
