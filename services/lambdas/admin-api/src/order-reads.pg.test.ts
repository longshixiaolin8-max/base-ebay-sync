import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** The screens about orders read what they show, and no more (decision 247). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "order-reads-test";
let db: Database;

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("reading orders (real Postgres)", () => {
  let tenant: string;
  let asked: string[] = [];
  const clear = async () => {
    for (const t of ["orders", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function get(path: string, query: Record<string, string> = {}) {
    asked = [];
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
    tenant = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`))[0]!.id;
    const [product] = await db.execute<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, cost_jpy, content_hash, status, images)
      VALUES (${tenant}, 'base-100000001', 'base', '見本の指輪', '長い説明', 1000, 400, 'h', 'published', '["https://x.example/1.jpg","https://x.example/2.jpg"]') RETURNING id`);
    // Twenty sold with 80% left, and numbers 1 to 5 with next to nothing.
    await db.execute(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, buyer_email, buyer_name, cost_jpy, sale_price_jpy, placed_at)
      SELECT ${tenant}, ${product!.id}, 'base', 'O-' || n, 1, 'PAID', 'buyer@example.com', '見本 太郎', CASE WHEN n <= 5 THEN 990 ELSE 200 END, 1000, now() - n * interval '1 minute' FROM generate_series(1, 25) n`);
    const unsafe = db.$client.unsafe.bind(db.$client);
    vi.spyOn(db.$client, "unsafe").mockImplementation(((query: string, ...rest: []) => {
      asked.push(query);
      return unsafe(query, ...rest);
    }) as typeof db.$client.unsafe);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it.each(["/admin/dashboard/summary", "/admin/orders/summary", "/admin/analytics/summary", "/admin/analytics/products", "/admin/commerce-dashboard"])(
    "%s reads no buyer and no description",
    async (path) => {
      await get(path);
      expect(asked.filter((q) => q.includes('from "orders"')).length).toBeGreaterThan(0);
      expect(asked.filter((q) => /buyer_|description_ja|tracking_number/.test(q))).toEqual([]);
    },
  );

  it("the list of orders comes with what it shows of the product, and one photo", async () => {
    const { orders, total } = await get("/admin/orders", { limit: "2" });
    expect(total).toBe(25);
    expect(orders[0]).toMatchObject({ externalOrderId: "O-1", buyerEmail: "buyer@example.com" });
    expect(orders[0].product).toEqual({ id: orders[0].productId, sku: "base-100000001", title: "見本の指輪", costJpy: 400, images: ["https://x.example/1.jpg"] });
    expect(asked.filter((q) => q.includes("description_ja"))).toEqual([]);
  });

  it("the orders below the average are paged from all of them, newest first", async () => {
    const names = async (query: Record<string, string>) => {
      const { orders, total } = await get("/admin/orders", { profitStatus: "below_average", ...query });
      return [orders.map((o: { externalOrderId: string; belowAverageMargin: boolean }) => (o.belowAverageMargin ? o.externalOrderId : "not below")), total];
    };
    expect(await names({})).toEqual([["O-1", "O-2", "O-3", "O-4", "O-5"], 5]);
    expect(await names({ limit: "2", offset: "2" })).toEqual([["O-3", "O-4"], 5]);
    expect(await names({ limit: "2", offset: "6" })).toEqual([[], 5]);
    expect(await names({ q: "O-25" })).toEqual([[], 0]);
  });

  it("the home screen adds the month up by shop", async () => {
    const home = await get("/admin/dashboard/summary");
    expect(Object.keys(home).sort()).toEqual(["basePublishedCount", "currentMonth", "ebayPublishedCount", "previousMonth", "trend"]);
    expect(home.currentMonth.orderCount + home.previousMonth.orderCount).toBe(25);
  });
});
