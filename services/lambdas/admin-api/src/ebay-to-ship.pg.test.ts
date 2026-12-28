import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Every eBay order still to be sent is asked about, not the oldest 200 (decision 251). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "ebay-to-ship-test";
let db: Database;
const calls: string[][] = [];

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
  listConnectedAccountIds: async () => ["account"],
  getAppCredentials: async () => ({}),
  getValidAccessToken: async () => "token",
  createEbayAdapter: () => ({
    getOrdersToShip: async (_t: string, ids: string[]) => {
      calls.push(ids);
      return new Map(ids.map((id) => [id, { shipBy: null, address: { line1: "x" }, referenceId: null }]));
    },
  }),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("the eBay orders to send (real Postgres)", () => {
  let tenant: string;
  const clear = async () => {
    for (const t of ["orders", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function get(query: Record<string, string> = {}) {
    const path = "/admin/orders/ebay-to-ship";
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: query, headers: { authorization: `Bearer ${tenant}` }, requestContext: { http: { method: "GET", path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    return { status: res.statusCode, ...(JSON.parse(res.body ?? "{}") as { orders: Record<string, object>; nextOffset: number | null }) };
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    const shops = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active'), (${NAME}, 'pro', 'active') RETURNING id`);
    tenant = shops[0]!.id;
    for (const { id } of shops) {
      // Two products in each of 230 orders, all placed in the same few minutes; one BASE order and one already sent.
      await db.execute(sql`WITH p AS (INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status)
          SELECT ${id}, 'base-' || (100000000 + n), 'base', '見本', 1000, 'h', 'published' FROM generate_series(1, 2) n RETURNING id)
        INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at)
        SELECT ${id}, p.id, CASE n WHEN 231 THEN 'base' ELSE 'ebay' END, CASE WHEN ${id} = ${tenant} THEN 'mine-' ELSE 'other-' END || n, 1, CASE n WHEN 232 THEN 'SHIPPED' ELSE 'PAID' END, now() - (n % 3) * interval '1 minute'
        FROM p, generate_series(1, 232) n`);
    }
  });
  beforeEach(() => void (calls.length = 0));
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("gives 200 orders and where the next ones start, each once, and only this shop's", async () => {
    const first = await get();
    expect([Object.keys(first.orders).length, first.nextOffset]).toEqual([200, 200]);
    expect(calls.map((c) => c.length)).toEqual([50, 50, 50, 50]);
    const second = await get({ offset: "200" });
    expect([Object.keys(second.orders).length, second.nextOffset]).toEqual([30, null]);
    const all = Object.keys({ ...first.orders, ...second.orders });
    expect(new Set(all)).toEqual(new Set(Array.from({ length: 230 }, (_, i) => `mine-${i + 1}`)));
    expect(JSON.stringify(first)).not.toContain("address");
  });

  it("refuses a start it cannot read, without asking eBay", async () => {
    for (const offset of ["-1", "x", "1.5", "1e9"]) expect((await get({ offset })).status, offset).toBe(400);
    expect(calls).toEqual([]);
  });
});
