import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** One product BASE cannot show must not keep the others out (decision 253). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "unread-products-test";
const SHOP = "unread-products-shop";
let db: Database;
let tenantId: string;
/** Only this test's own shop, never the others in the same database. */
vi.mock("@ai-ec/db", async (original) => ({
  ...(await original<typeof import("@ai-ec/db")>()),
  listWorkerEligibleTenants: async () => [{ id: tenantId, subscriptionStatus: "active" }],
  tenantSyncCapabilities: () => ({ syncExistingInventory: true, onboardNewProducts: true }),
}));
vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  enqueue: async () => undefined,
  resolveOutdatedPhotoErrors: async () => 0,
  getAppCredentials: async () => ({ clientId: "c", clientSecret: "s" }),
  listConnectedAccountIds: async () => [SHOP],
  getValidAccessToken: async () => "token",
  runResumableJob: async (_db: unknown, _job: string, _after: unknown, run: () => unknown) => run(),
}));
const { handler, verifySlotOf } = await import("./handler.js");

const photos = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`img${i + 1}_origin`, `https://img.example/${i}.jpg`]));

describe.skipIf(!DATABASE_URL)("a product BASE cannot show (real Postgres)", () => {
  let shop: Array<{ id: number; stock: number; title: string; modified: number; photos: number }>;
  let broken: Map<number, number>;
  let asked: number[];
  /** What BASE says of a product in place of the usual. */
  let odd: Record<number, object>;

  const clear = async () => {
    for (const t of ["audit_log", "sync_jobs", "sync_errors", "product_change_targets", "product_changes", "listing_holds", "ai_listing_draft", "channel_listings", "inventory_events", "inventory_master", "product_candidates", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE ${`base:${SHOP}:%`}`);
  };
  const poll = async (minutes = 0) => {
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 29, 0, minutes)));
    asked = [];
    await handler();
  };
  const stock = async () => Object.fromEntries((await db.execute<{ sku: string; quantity: number }>(sql`SELECT p.sku, i.quantity FROM product_master p JOIN inventory_master i ON i.product_id = p.id WHERE p.tenant_id = ${tenantId} ORDER BY 1`)).map((r) => [r.sku, r.quantity]));
  const notices = async () =>
    (await db.execute<{ code: string; o: string | null; resolved: boolean; channel: string | null; mine: boolean }>(sql`SELECT error_code AS code, payload->>'externalProductId' AS o, resolved, channel, product_id IS NOT NULL AS mine FROM sync_errors WHERE tenant_id = ${tenantId} ORDER BY 2, created_at`)).map((r) => [r.code, r.o, r.resolved, r.channel, r.mine]);
  const add = (...ids: number[]) => shop.push(...ids.map((id) => ({ id, stock: 1, title: `見本${id}`, modified: 1_790_000_000, photos: 5 })));
  const item = (p: (typeof shop)[number], detail: boolean) => ({ item_id: p.id, title: p.title, detail: "見本です。", price: 5000, stock: p.stock, modified: p.modified, visible: 1, variations: [], ...photos(detail ? p.photos : Math.min(p.photos, 5)), ...odd[p.id] });

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    shop = [];
    broken = new Map();
    odd = {};
    vi.stubGlobal("fetch", async (url: string) => {
      const id = Number(/items\/detail\/(\d+)/.exec(url)?.[1]);
      if (!id) return Response.json({ items: shop.map((p) => item(p, false)) });
      asked.push(id);
      const status = broken.get(id);
      if (status) return new Response(status === 400 ? '{"error":"hour_api_limit"}' : "x", { status });
      return Response.json({ item: item(shop.find((p) => p.id === id)!, true) });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("brings in the others, tells the seller, and brings it in once BASE shows it", async () => {
    add(1, 2, 3);
    broken.set(1, 404);
    await poll();
    expect(await stock()).toEqual({ "base-2": 1, "base-3": 1 });
    // Not a failure of BASE as a whole: it must not count toward leaving BASE alone.
    expect(await notices()).toEqual([["base_product_unread", "1", false, null, false]]);
    await poll(15);
    expect(await notices()).toHaveLength(1);
    broken.clear();
    await poll(30);
    expect(Object.keys(await stock())).toEqual(["base-1", "base-2", "base-3"]);
    expect(await notices()).toEqual([["base_product_unread", "1", true, null, false]]);
  });

  it("still takes the stock of a changed product, and its new text once it can be read", async () => {
    add(1, 2);
    await poll();
    Object.assign(shop[0]!, { stock: 0, title: "新しい名前", modified: 1_790_000_100 });
    Object.assign(shop[1]!, { stock: 7, modified: 1_790_000_100 });
    broken.set(1, 404);
    await poll(15);
    expect(await stock()).toEqual({ "base-1": 0, "base-2": 7 });
    expect(await notices()).toEqual([["base_product_unread", "1", false, null, true]]);
    const title = async () => (await db.execute<{ title: string }>(sql`SELECT title FROM product_master WHERE tenant_id = ${tenantId} AND sku = 'base-1'`))[0]!.title;
    expect(await title()).toBe("見本1");
    broken.clear();
    await poll(30);
    expect(await title()).toBe("新しい名前");
    expect((await notices())[0]![2]).toBe(true);
  });

  it("gets past any number of them, a few at a time", async () => {
    add(1, 2, 3, 4, 5, 6);
    for (const id of [1, 2, 3, 4, 5]) broken.set(id, 404);
    await poll();
    expect(asked).toEqual([1, 2, 3]); // three in a row: BASE may be down
    await poll(15);
    expect(await stock()).toEqual({ "base-6": 1 });
    const again = new Set<number>();
    for (let i = 2; i < 12; i++) {
      await poll(i * 15);
      expect(asked).toHaveLength(3);
      asked.forEach((id) => again.add(id));
    }
    expect(again.size).toBe(5);
  });

  it("keeps what was read when BASE refuses to go on, and blames no product for it", async () => {
    add(1, 2, 3);
    broken.set(2, 401);
    await poll();
    expect([await stock(), asked]).toEqual([{ "base-1": 1 }, [1, 2]]);
    expect(await notices()).toEqual([["product_fetch_failed", null, false, "base", false]]);
  });

  it("keeps the calls-used-up answer for what it is, and says nothing when only the daily second look fails", async () => {
    add(1, 2);
    broken.set(1, 400);
    await poll();
    expect(asked).toEqual([1]);
    expect((await notices()).filter(([code]) => code === "base_product_unread")).toEqual([]);
    await clear();
    broken.clear();
    const slot = verifySlotOf("base-1") * 15;
    await poll(slot + 15);
    broken.set(1, 404);
    await poll(slot + 24 * 60); // nothing changed on BASE: the look itself failed
    expect(asked).toContain(1);
    expect(await notices()).toEqual([]);
  });

  it("closes the notice of a product that is no longer on BASE", async () => {
    add(1, 2);
    broken.set(1, 404);
    await poll();
    shop.shift();
    await poll(15);
    expect(await notices()).toEqual([["base_product_unread", "1", true, null, false]]);
  });

  // Of each, BASE says something this service's tables cannot hold (decision 264).
  for (const [what, bad] of [["no price", { price: null }], ["a price past any limit", { price: 99_999_999_999 }], ["no name", { title: null }]] as const) {
    it.each([2, 5])(`brings in the others next to a product with ${what} (%i photos)`, async (n) => {
      add(1, 2, 3);
      shop.forEach((p) => (p.photos = n));
      odd = { 1: bad };
      await poll();
      expect(await stock()).toEqual({ "base-2": 1, "base-3": 1 });
      expect(await notices()).toEqual([["base_product_unread", "1", false, null, false]]);
      await poll(15);
      expect(await notices()).toEqual([["base_product_unread", "1", false, null, false]]);
      odd = {};
      await poll(30);
      expect(Object.keys(await stock())).toEqual(["base-1", "base-2", "base-3"]);
      expect((await notices())[0]![2]).toBe(true);
    });

    it(`takes everyone's stock, and tells eBay, when a known product is changed to ${what}`, async () => {
      add(1, 2, 3);
      shop.forEach((p) => (p.photos = 2));
      await poll();
      await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) SELECT tenant_id, id, 'ebay', 'v1|1|0', 'published' FROM product_master WHERE tenant_id = ${tenantId} AND sku = 'base-1'`);
      shop.forEach((p) => Object.assign(p, { stock: 0, title: `${p.title}改`, modified: p.modified + 100 }));
      odd = { 1: bad };
      await poll(15);
      expect(await stock()).toEqual({ "base-1": 0, "base-2": 0, "base-3": 0 });
      expect(await notices()).toEqual([["base_product_unread", "1", false, null, true]]);
      expect(await db.execute(sql`SELECT 1 FROM sync_jobs WHERE tenant_id = ${tenantId} AND type = 'ebay_update'`)).toHaveLength(1);
      await poll(30);
      expect(await notices()).toHaveLength(1);
      expect(await db.execute(sql`SELECT 1 FROM sync_jobs WHERE tenant_id = ${tenantId} AND type = 'ebay_update'`)).toHaveLength(1);
    });
  }

  it("keeps a name with a character no text can hold, without that character", async () => {
    add(1, 2);
    odd = { 1: { title: "見\u0000本", detail: "\u0000説明" } };
    await poll();
    expect((await db.execute<{ title: string; d: string }>(sql`SELECT title, description_ja AS d FROM product_master WHERE tenant_id = ${tenantId} AND sku = 'base-1'`))[0]).toEqual({ title: "見本", d: "説明" });
    expect(await notices()).toEqual([]);
  });

  it.each([
    ["a price past any limit", { price: 3_000_000_000 }, true],
    // Left out by BASE: no change, nothing to tell.
    ["no price", { price: null }, false],
    ["no name", { title: null }, false],
    ["no text", { detail: null }, false],
  ])("goes on when a product made here is changed on BASE to %s, and takes the next change", async (_what, bad, told) => {
    const [mine] = await db.execute<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, content_hash, updated_at)
      VALUES (${tenantId}, 'app-NL00000000000000A2', 'ebay', 'ここで作った商品', '見本です。', 5000, 'h', '2026-01-01') RETURNING id`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${tenantId}, ${mine!.id}, 'base', 'published', '1')`);
    const now = async () => (await db.execute<{ title: string; price_jpy: number }>(sql`SELECT title, price_jpy FROM product_master WHERE id = ${mine!.id}`))[0];
    add(1, 2);
    shop[0]!.title = "ここで作った商品";
    odd[1] = bad;
    await poll();
    await poll(15);
    expect(await stock()).toEqual({ "base-2": 1 });
    expect(await now()).toEqual({ title: "ここで作った商品", price_jpy: 5000 });
    expect(await notices()).toEqual(told ? [["base_product_unread", "1", false, null, true]] : []);

    odd[1] = { price: 6000 };
    await poll(30);
    expect((await now())!.price_jpy).toBe(6000);
    expect(await notices()).toEqual(told ? [["base_product_unread", "1", true, null, true]] : []);
  });

  it("does not blame a product when the database itself fails", async () => {
    add(1, 2);
    await poll();
    shop.forEach((p) => Object.assign(p, { stock: 5, title: "改", modified: p.modified + 100 }));
    const real = db;
    db = new Proxy(real, { get: (t, k) => (k === "transaction" ? async () => Promise.reject(Object.assign(new Error("terminating connection"), { code: "57P01" })) : Reflect.get(t, k)) });
    try {
      await poll(15);
    } finally {
      db = real;
    }
    expect((await notices()).map(([code]) => code)).toEqual(["product_fetch_failed"]);
  });
});
