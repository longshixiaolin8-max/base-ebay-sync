import { BaseAdapter } from "@ai-ec/adapter-base";
import { createDbClient, orders, productMaster, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** One order BASE cannot show must not keep the others out (decision 252). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "unread-orders-test";
vi.mock("./secrets.js", async (original) => ({
  ...(await original<typeof import("./secrets.js")>()),
  listConnectedAccountIds: async () => ["unread-orders-shop"],
  getValidAccessToken: async () => "token",
}));
const { pollChannelSales } = await import("./sales-sync.js");
const { checkOrderCancellations } = await import("./order-cancellations.js");
const { baseQuotaScope } = await import("./api-quota.js");

const NOW = new Date("2026-12-28T00:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe.skipIf(!DATABASE_URL)("an order BASE cannot show (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  /** What BASE has: the time each order was placed, and what its details answer. */
  let shop: Array<{ key: string; placed: Date }>;
  let answers: Record<string, unknown>;
  let asked: string[];
  const base = new BaseAdapter({ clientId: "c", clientSecret: "s" });

  const clear = async () => {
    for (const t of ["audit_log", "sync_errors", "orders", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
  };
  const clearQuota = () => db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE ${`${baseQuotaScope("unread-orders-shop")}:%`}`);
  const poll = (minutes: number, over: object = {}) =>
    pollChannelSales(tenantId, base, new Date(at(minutes).getTime() - 5 * 60_000), db, "inventory_sync", { catchUp: { marginMs: 4 * 60_000, maxMs: 7 * 24 * 3600_000, now: at(minutes) }, quotaScope: baseQuotaScope, ...over });
  const taken = async () => (await db.execute<{ o: string }>(sql`SELECT payload->'sale'->>'externalOrderId' AS o FROM jobs WHERE type = 'inventory_sync' AND payload->>'tenantId' = ${tenantId} ORDER BY 1`)).map((r) => r.o);
  const notices = async () =>
    (await db.execute<{ o: string; resolved: boolean; channel: string | null }>(sql`SELECT payload->>'externalOrderId' AS o, resolved, channel FROM sync_errors WHERE tenant_id = ${tenantId} ORDER BY 1`)).map((r) => [r.o, r.resolved, r.channel]);
  const cursor = async () => (await db.execute<{ cursor: string }>(sql`SELECT cursor FROM job_cursors WHERE job LIKE ${`sales-seen:${tenantId}:%`}`))[0]?.cursor;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    await db.execute(sql`DELETE FROM job_cursors WHERE job LIKE ${`sales-seen:${tenantId}:%`}`);
    await clearQuota();
    asked = [];
    answers = {};
    shop = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const key = /orders\/detail\/([^/?]+)/.exec(url)?.[1];
      if (!key) return Response.json({ orders: shop.map((o) => ({ unique_key: o.key, ordered: o.placed.getTime() / 1000 })) });
      asked.push(key);
      const status = answers[key];
      if (typeof status === "number") return new Response(status === 400 ? '{"error":"hour_api_limit"}' : "x", { status });
      if (status === "odd") return Response.json({});
      const placed = shop.find((o) => o.key === key)?.placed ?? NOW;
      return Response.json({ order: { unique_key: key, ordered: placed.getTime() / 1000, order_items: [{ item_id: 1, amount: 1, total: 100 }], ...(status as object) } });
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    if (!db) return;
    await clear();
    await clearQuota();
    await db.execute(sql`DELETE FROM job_cursors WHERE job LIKE ${`sales-seen:${tenantId}:%`}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });
  const sell = (...keys: string[]) => shop.push(...keys.map((key) => ({ key, placed: at(-1) })));

  it("takes in the others, tells the seller, and reads it again by itself", async () => {
    sell("A", "B", "C");
    answers.B = 404;
    expect(await poll(0)).toEqual({ complete: true });
    expect(await taken()).toEqual(["A", "C"]);
    // Not a failure of BASE as a whole: it must not count toward leaving BASE alone.
    expect(await notices()).toEqual([["B", false, null]]);
    expect(await cursor()).toBe(at(0).toISOString());

    await poll(1);
    expect(await notices()).toHaveLength(1);
    // Long out of the few minutes looked back on, and still read.
    shop.length = 0;
    delete answers.B;
    await poll(600);
    expect(await taken()).toEqual(["A", "B", "C"]);
    expect(await notices()).toEqual([["B", true, null]]);
    asked.length = 0;
    await poll(601);
    expect(asked).toEqual([]);
  });

  it("closes the notice of an order that turns out to be cancelled, and gives up after a week", async () => {
    sell("B", "D");
    Object.assign(answers, { B: "odd", D: 404 });
    await poll(0);
    answers.B = { dispatch_status: "cancelled" };
    await poll(5);
    expect(await taken()).toEqual([]);
    expect(await notices()).toEqual([["B", true, null], ["D", false, null]]);
    shop.length = 0;
    asked.length = 0;
    await db.execute(sql`UPDATE sync_errors SET created_at = ${at(0).toISOString()} WHERE tenant_id = ${tenantId}`);
    await poll(8 * 24 * 60);
    expect(asked).toEqual([]);
    expect(await notices()).toContainEqual(["D", false, null]);
  });

  it("gets past any number of them", async () => {
    sell("1", "2", "3", "4", "5", "ok");
    for (const k of ["1", "2", "3", "4", "5"]) answers[k] = 404;
    await expect(poll(0)).rejects.toThrow("404"); // three in a row: BASE may be down
    expect(asked).toEqual(["1", "2", "3"]);
    await poll(1);
    expect(await taken()).toEqual(["ok"]);
    expect((await notices()).map(([o]) => o)).toEqual(["1", "2", "3", "4", "5"]);
    // At most three of them each time, and each has its turn.
    const again = new Set<string>();
    for (let m = 2; m < 12; m++) {
      asked.length = 0;
      await poll(m);
      expect(asked).toHaveLength(3);
      asked.forEach((k) => again.add(k));
    }
    expect(again.size).toBe(5);
  });

  it("keeps what was read when BASE refuses to go on, and blames no order for it", async () => {
    sell("A", "B", "C");
    answers.B = 401;
    await expect(poll(0)).rejects.toThrow("401");
    expect([await taken(), await notices(), asked]).toEqual([["A"], [], ["A", "B"]]);
    expect(await cursor()).toBeUndefined();
    answers.B = 400; // the hour's calls are used up
    await poll(1);
    expect([await taken(), await notices(), await cursor()]).toEqual([["A"], [], undefined]);
  });

  it("does not hold back the cancellations of the other orders", async () => {
    const [p] = await db.insert(productMaster).values({ tenantId, sku: "base-1", sourceChannel: "base", title: "x", priceJpy: 1000, contentHash: "x" }).returning({ id: productMaster.id });
    for (const o of ["A", "B", "C"]) await db.insert(orders).values({ tenantId, productId: p!.id, channel: "base", externalOrderId: o, quantity: 1, status: "PAID", placedAt: new Date() });
    Object.assign(answers, { A: { dispatch_status: "cancelled" }, B: 404, C: { dispatch_status: "cancelled" } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await checkOrderCancellations(db, tenantId, { base: { adapter: base } }, () => true)).cancelled).toBe(2);
    vi.restoreAllMocks();
  });
});
