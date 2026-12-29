import { contentHash, draftPriceCents } from "@ai-ec/core";
import { createDbClient, keptSellerChoices, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The dollar price a seller sees and sets, when the BASE price moved after the English was written (decision 174). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "draft-price-test";
let db: Database;

const enqueue = vi.fn(async () => undefined);
vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  getQueueUrls: () => ({ ebaySync: "ebay-sync" }),
  enqueue: (...args: unknown[]) => enqueue(...(args as [])),
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

const text = { title: "見本の腕輪", descriptionHtml: "見本です。", images: [] as string[] };
const hashAt = (priceJpy: number) => contentHash({ ...text, priceJpy });

describe.skipIf(!DATABASE_URL)("the eBay price after a BASE price change (real Postgres)", () => {
  let tenant: string;
  let product: string;
  const one = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query))[0]!;
  const clear = async () => {
    for (const t of ["product_changes", "channel_listings", "ai_listing_draft", "audit_log", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function call(method: "GET" | "POST", path: string, body?: unknown) {
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: {}, headers: { authorization: `Bearer ${tenant}` }, body: body === undefined ? undefined : JSON.stringify(body), requestContext: { http: { method, path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    return { status: res.statusCode, body: JSON.parse(res.body ?? "{}") };
  }
  const shown = async () => (await call("GET", `/admin/products/${product}`)).body.draft.suggestedPriceUsd as number;
  /** What the publish worker makes of the saved draft, in cents. */
  async function sent() {
    const d = await one<{ price: number; hash: string; yen: number }>(sql`SELECT suggested_price_usd_cents AS price, source_content_hash AS hash, source_price_jpy AS yen FROM ai_listing_draft WHERE product_id = ${product}`);
    const p = await one<{ yen: number; hash: string }>(sql`SELECT price_jpy AS yen, content_hash AS hash FROM product_master WHERE id = ${product}`);
    const draft = { sourceContentHash: d.hash, sourcePriceJpy: d.yen, suggestedPriceUsd: d.price };
    return draftPriceCents(draft, { title: text.title, descriptionJa: text.descriptionHtml, images: text.images, priceJpy: p.yen, contentHash: p.hash });
  }
  const baseChanges = (yen: number, title = text.title) =>
    db.execute(sql`UPDATE product_master SET price_jpy = ${yen}, title = ${title}, content_hash = ${contentHash({ ...text, title, priceJpy: yen })} WHERE id = ${product}`);

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ rates: { USD: 0.0065 }, date: "2026-12-25", amount: 1, base: "JPY" })));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  beforeEach(async () => {
    await clear();
    tenant = (await one<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`)).id;
    product = (await one<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, cost_jpy, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', ${text.title}, ${text.descriptionHtml}, 10000, 5000, ${hashAt(10000)}, 'ai_generated') RETURNING id`)).id;
    await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, source_price_jpy, suggested_price_usd_cents, price_set_by, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition)
      VALUES (${tenant}, ${product}, ${hashAt(10000)}, 10000, 10000, 'merchant', 'Sample Bracelet', '<p>x</p>', '[]', '{}', '{}', 'NEW')`);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("is on the screen as it will be sent", async () => {
    expect([await shown(), await sent()]).toEqual([10000, 10000]);
    await baseChanges(12000);
    expect(await sent()).toBe(12000);
    expect(await shown()).toBe(12000);
    await baseChanges(0); // the page still opens
    expect(await shown()).toBe(10000);
  });

  it("is the one the seller typed after the change, not raised once more", async () => {
    await baseChanges(12000);
    expect((await call("POST", `/admin/products/${product}/draft-price`, { suggestedPriceUsd: 110 })).status).toBe(200);
    expect(await sent()).toBe(11000);
    expect(await shown()).toBe(11000);
    await baseChanges(6000); // and follows BASE from there
    expect(await sent()).toBe(5500);
  });

  it("is the calculated one the seller agreed to on a live listing", async () => {
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) VALUES (${tenant}, ${product}, 'ebay', 'base-100000001', 'published')`);
    await baseChanges(12000);
    const res = await call("POST", `/admin/products/${product}/apply-dynamic-price`, {});
    expect(res.status).toBe(202);
    expect(await sent()).toBe(Math.round(res.body.priceUsd * 100));
  });

  it("is the seller's own one on a live listing, and follows BASE from there", async () => {
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) VALUES (${tenant}, ${product}, 'ebay', 'base-100000001', 'published')`);
    await baseChanges(12000);
    expect((await call("POST", `/admin/products/${product}/apply-dynamic-price`, { ownUsdCents: 15000 })).status).toBe(202);
    expect([await sent(), await shown()]).toEqual([15000, 15000]);
    await baseChanges(6000);
    expect(await sent()).toBe(7500);
  });

  describe("set while the English has to be written again (decision 185)", () => {
    /** The price the rewritten draft carries, as the ai worker makes it. */
    async function rewritten() {
      const d = await one<{ price: number; yen: number }>(sql`SELECT suggested_price_usd_cents AS price, source_price_jpy AS yen FROM ai_listing_draft WHERE product_id = ${product}`);
      const { yen } = await one<{ yen: number }>(sql`SELECT price_jpy AS yen FROM product_master WHERE id = ${product}`);
      return keptSellerChoices({ human: null, priceUsdCents: d.price, priceSetBy: "merchant", priceJpy: d.yen, notes: null }, { priceJpy: yen, condition: "NEW" }).price?.suggestedPriceUsd;
    }
    const freshness = async () => (await call("GET", `/admin/products/${product}`)).body.draft.freshness;

    it("is not raised by the change on BASE it was chosen after, before or after approval", async () => {
      await baseChanges(12000, "別の見本の腕輪");
      expect(await rewritten()).toBe(12000); // the older price does follow BASE
      expect((await call("POST", `/admin/products/${product}/draft-price`, { suggestedPriceUsd: 110 })).status).toBe(200);
      expect([await rewritten(), await shown(), await freshness()]).toEqual([11000, 11000, "stale"]);
      await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) VALUES (${tenant}, ${product}, 'ebay', 'base-100000001', 'published')`);
      await baseChanges(13000, "別の見本の腕輪");
      expect((await call("POST", `/admin/products/${product}/apply-dynamic-price`, { ownUsdCents: 15000 })).status).toBe(202);
      expect([await rewritten(), await freshness()]).toEqual([15000, "stale"]);
      await baseChanges(6500, "別の見本の腕輪"); // and follows BASE from there
      expect(await rewritten()).toBe(7500);
    });

    it("follows BASE when the text and the price go back to what the English was written from", async () => {
      await baseChanges(20000, "別の見本の腕輪");
      expect((await call("POST", `/admin/products/${product}/draft-price`, { suggestedPriceUsd: 220 })).status).toBe(200);
      await baseChanges(10000);
      expect(await freshness()).toBe("current");
      expect([await sent(), await shown()]).toEqual([11000, 11000]);
    });
  });

  describe("held on eBay after a big change on BASE (decision 180)", () => {
    const live = () =>
      db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status, last_synced_price_jpy, last_synced_price_usd_cents) VALUES (${tenant}, ${product}, 'ebay', 'base-100000001', 'published', 10000, 10000)`);
    const waiting = async () => (await call("GET", `/admin/products/${product}/profit-preview`)).body.priceWaiting;
    const apply = (body: unknown) => call("POST", `/admin/products/${product}/apply-dynamic-price`, body);

    it("is said, and over once the seller decides, the present price included", async () => {
      await live();
      await baseChanges(14900);
      expect(await waiting()).toBeNull();
      await baseChanges(20000);
      expect(await waiting()).toEqual({ fromJpy: 10000, toJpy: 20000 });
      expect((await apply({ ownUsdCents: 10000 })).status).toBe(202);
      expect([await waiting(), await sent()]).toEqual([null, 10000]);
      await baseChanges(5000); // the next jump is asked about again
      expect(await waiting()).toEqual({ fromJpy: 20000, toJpy: 5000 });
    });

    it("is not asked about a price set in this service, nor a product not on eBay", async () => {
      await baseChanges(20000);
      expect(await waiting()).toBeNull();
      await live();
      expect(await waiting()).not.toBeNull();
      const byUs = (after: number) => db.execute(sql`INSERT INTO product_changes (tenant_id, product_id, source, actor, fields) VALUES (${tenant}, ${product}, 'admin', 'u', ${JSON.stringify({ priceJpy: { before: 10000, after } })}::jsonb)`);
      await byUs(2000); // another price than the present one
      expect(await waiting()).not.toBeNull();
      await byUs(20000);
      expect(await waiting()).toBeNull();
      await db.execute(sql`INSERT INTO product_changes (tenant_id, product_id, source, actor, fields) VALUES (${tenant}, ${product}, 'admin', 'u', '{"titleJa":{"before":"a","after":"b"}}'::jsonb)`);
      expect(await waiting()).toBeNull();
    });

    it("goes back on sale when the seller decides a price for one stopped as a loss", async () => {
      await live();
      await db.execute(sql`UPDATE channel_listings SET paused_reason = 'loss_risk' WHERE product_id = ${product}`);
      expect((await apply({ ownUsdCents: 15000 })).status).toBe(202);
      expect(await one(sql`SELECT paused_reason AS r FROM channel_listings WHERE product_id = ${product}`)).toEqual({ r: null });
    });

    it("stays off sale while the English has to be written again: the old price would sell at a loss", async () => {
      await live();
      await db.execute(sql`UPDATE channel_listings SET paused_reason = 'loss_risk' WHERE product_id = ${product}`);
      await baseChanges(10500, "別の見本の腕輪");
      expect((await apply({ ownUsdCents: 15000 })).status).toBe(202);
      expect(await one(sql`SELECT paused_reason AS r FROM channel_listings WHERE product_id = ${product}`)).toEqual({ r: "loss_risk" });
    });

    it("stays held while the English has to be written again: the price would move once more", async () => {
      await live();
      await baseChanges(20000, "別の見本の腕輪");
      expect((await apply({ ownUsdCents: 15000 })).status).toBe(202);
      expect(await waiting()).not.toBeNull();
    });
  });

  it("goes with a condition the seller chose, remembered together with what the text said", async () => {
    const human = async () => (await one<{ h: unknown }>(sql`SELECT human_corrected_fields AS h FROM ai_listing_draft WHERE product_id = ${product}`)).h;
    const choose = async (condition: string) => {
      const res = await call("POST", `/admin/products/${product}/draft-condition`, { condition });
      const { html } = await one<{ html: string }>(sql`SELECT description_html_en AS html FROM ai_listing_draft WHERE product_id = ${product}`);
      expect([res.status, res.body.descriptionHtmlEn]).toEqual([200, html]);
    };
    await choose("USED_GOOD");
    await choose("USED_ACCEPTABLE");
    expect(await human()).toEqual({ condition: { chosen: "USED_ACCEPTABLE", instead: "NEW" } });
    await choose("NEW"); // back to what the text says: no choice left to keep
    expect(await human()).toBeNull();
  });

  it("does not make an English text current that was written for another title", async () => {
    await baseChanges(12000, "見本の指輪");
    await call("POST", `/admin/products/${product}/draft-price`, { suggestedPriceUsd: 110 });
    expect((await call("GET", `/admin/products/${product}`)).body.draft.freshness).toBe("stale");
    expect(await shown()).toBe(11000);
  });
});
