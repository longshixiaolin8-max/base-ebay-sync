import { readFileSync } from "node:fs";
import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Every route of handler.ts, called by one shop with the numbers of another shop's products,
 * orders and records. The routes are read from the source, so a new one is covered as it is added.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "other-shop-test";
/** In every text the other shop owns: an answer that holds it shows that shop's data. */
const SECRET = "OTHERSHOPONLY";
let db: Database;

vi.mock("@ai-ec/lambda-shared", async (original) => {
  const { enqueueJob } = await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db");
  return {
    ...(await original<typeof import("@ai-ec/lambda-shared")>()),
    getDb: () => db,
    requireCloudFrontOrigin: () => undefined,
    emitSecurityDenialMetric: () => undefined,
    verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
    // Connected to both sites, so that a route goes on to look for the number; no call leaves (fetch below).
    getAppCredentials: async () => ({ clientId: "c", clientSecret: "s", ruName: "r", sandbox: true, devId: "d" }),
    getValidAccessToken: async () => "token",
    getQueueUrls: () => ({ aiGenerate: "ai_generate", ebaySync: "ebay_sync", shopifySync: "shopify_sync", inventorySync: "inventory_sync" }),
    enqueue: (type: string, payload: unknown) => enqueueJob(db, type, payload),
  };
});
const { handler } = await import("./handler.js");

const source = readFileSync(new URL("./handler.ts", import.meta.url), "utf8");

/** Something for every route to read, so that it gets as far as looking for the number. */
const EVERY_FIELD = {
  title: "x", titleJa: "x", descriptionJa: "x", priceJpy: 9999, suggestedPriceUsd: 99, stock: 7, quantity: 7, seen: 1, expected: 1, status: "PAID",
  trackingNumber: "123456789", shippingCarrierCode: "japan_post", condition: "NEW", itemSpecifics: { Brand: "x" }, aspects: { Brand: "x" }, seoKeywords: ["x"],
  notes: "x", internalNotes: "x", costJpy: 1, shippingCostUsd: 1, targetMarginRatio: 0.1, pinned: true, target: "ebay", channel: "ebay", itemId: "100000000001", externalId: "100000000001", percent: 10, priceUsdCents: 5000, live: 2,
};

/** Routes with a number in the path, as [method, "/admin/products/[^/]+/edit"]; and those without. */
function routes(): { numbered: [string, string][]; plain: [string, string][] } {
  const numbered: [string, string][] = [];
  const plain: [string, string][] = [];
  for (const line of source.split("\n")) {
    const methods = [...line.matchAll(/method === "([A-Z]+)"/g)].map((m) => m[1]!);
    const pattern = /\/\^(.+?)\$\/\.test\(path\)/.exec(line)?.[1]?.replaceAll("\\/", "/");
    const exact = /path === "([^"]+)"/.exec(line)?.[1];
    for (const method of methods) {
      if (pattern) for (const one of alternatives(pattern)) numbered.push([method, one]);
      else if (exact) plain.push([method, exact]);
    }
  }
  return { numbered, plain };
}
function alternatives(pattern: string): string[] {
  const group = /\(([^()]+)\)/.exec(pattern);
  return group ? group[1]!.split("|").map((a) => pattern.replace(group[0], a)) : [pattern];
}

describe.skipIf(!DATABASE_URL)("another shop's numbers (real Postgres)", () => {
  let me: string;
  let other: string;
  let ids: Record<string, string>;
  const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const clear = async () => {
    const mine = sql`(SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["orders", "sync_errors", "sync_jobs", "audit_log", "new_listings", "listing_templates", "product_candidates", "usage_counters", "oauth_connections", "idempotency_keys", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN ${mine}`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };

  /** One product with everything that can hang on it, in one shop. */
  async function fill(tenant: string, text: string) {
    const product = await one(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, cost_jpy, content_hash, status, images)
      VALUES (${tenant}, ${`base-${text}`}, 'base', ${`${text} title`}, ${`${text} description`}, 5000, 1000, 'h', 'active', ${JSON.stringify([`https://example.com/${text}.jpg`])}::jsonb) RETURNING id`);
    await db.execute(sql`INSERT INTO inventory_master (product_id, tenant_id, quantity) VALUES (${product}, ${tenant}, 1)`);
    await db.execute(sql`INSERT INTO inventory_events (tenant_id, product_id, channel, event_type, sequence_at, absolute_quantity, external_event_id) VALUES (${tenant}, ${product}, 'base', 'base_stock_report', now(), 1, ${text})`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status, last_error) VALUES (${tenant}, ${product}, 'base', ${text}, 'published', NULL), (${tenant}, ${product}, 'ebay', NULL, 'pending_approval', ${text})`);
    await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, condition, confidence_flags, suggested_price_usd_cents)
      VALUES (${tenant}, ${product}, 'h', ${`${text} draft`}, ${`<p>${text}</p>`}, ${JSON.stringify([{ ebayCategoryId: "261994", label: text }])}::jsonb, ${JSON.stringify({ Brand: text })}::jsonb, 'USED_EXCELLENT', '{}'::jsonb, 6000)`);
    await db.execute(sql`INSERT INTO listing_holds (product_id, tenant_id, content_hash, gaps, reason, missing_aspects) VALUES (${product}, ${tenant}, 'h', '["condition"]'::jsonb, 'needs_merchant', ${JSON.stringify([text])}::jsonb)`);
    await db.execute(sql`INSERT INTO sns_content (product_id, tenant_id) VALUES (${product}, ${tenant})`);
    await db.execute(sql`INSERT INTO product_candidates (tenant_id, sku, external_id, title, price_jpy, quantity) VALUES (${tenant}, ${`base-c-${text}`}, ${`c-${text}`}, ${text}, 100, 1)`);
    const order = await one(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at) VALUES (${tenant}, ${product}, 'ebay', ${text}, 1, 'ORDER_RECEIVED', now()) RETURNING id`);
    const job = await one(sql`INSERT INTO sync_jobs (tenant_id, type, idempotency_key, product_id, payload, status) VALUES (${tenant}, 'ebay_update', ${text}, ${product}, '{}'::jsonb, 'failed') RETURNING id`);
    const error = await one(sql`INSERT INTO sync_errors (tenant_id, channel, product_id, error_code, error_message) VALUES (${tenant}, 'ebay', ${product}, 'ai_generate_failed', ${text}) RETURNING id`);
    const change = await one(sql`INSERT INTO product_changes (tenant_id, product_id, source, actor, fields) VALUES (${tenant}, ${product}, 'admin', ${text}, ${JSON.stringify({ title: { before: `${text} old`, after: `${text} title` } })}::jsonb) RETURNING id`);
    await db.execute(sql`INSERT INTO product_change_targets (change_id, tenant_id, product_id, channel, status, last_error) VALUES (${change}, ${tenant}, ${product}, 'base', 'failed', ${text})`);
    const listing = await one(sql`INSERT INTO new_listings (tenant_id, title_ja, description_ja) VALUES (${tenant}, ${text}, ${text}) RETURNING id`);
    const template = await one(sql`INSERT INTO listing_templates (tenant_id, channel, body) VALUES (${tenant}, 'base', ${text}) RETURNING id`);
    await db.execute(sql`INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id) VALUES (${tenant}, ${text}, 'product_price_changed', 'product', ${product})`);
    return { product, order, job, error, change, listing, template, sku: `base-c-${text}` };
  }

  /** The path with the other shop's number of the right kind in each place. */
  function pathWith(pattern: string, own: Record<string, string>): string {
    const kind = (before: string): string => {
      const found = { products: "product", orders: "order", "sync-errors": "error", changes: "change", "listing-holds": "product", jobs: "job", "product-candidates": "sku", tenants: "tenant" }[before];
      return found ? own[found]! : "ebay"; // a site's name (oauth, channel-isolation)
    };
    const parts = pattern.split("/");
    // "[^/]+" itself holds a slash: "[^" and "]+" are its two halves.
    const out: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === "[^") {
        out.push(kind(out[out.length - 1]!));
        i++;
      } else out.push(parts[i]!);
    }
    return out.join("/");
  }

  async function call(tenant: string, method: string, path: string, text?: string): Promise<{ status: number; body: string }> {
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: {}, body: method === "GET" ? undefined : (text ?? JSON.stringify({ ...EVERY_FIELD, ...(path.endsWith("/photos") ? { seen: [], images: [] } : path.endsWith("/edit") ? { seen: {} } : {}) })), headers: { authorization: `Bearer ${tenant}` }, requestContext: { http: { method, path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    return { status: res.statusCode!, body: res.body ?? "" };
  }

  /** Everything the other shop has, and any work queued for its products. */
  async function everythingOf(tenant: string): Promise<string> {
    const tables = await db.execute<{ t: string }>(sql`SELECT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables b USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND b.table_type = 'BASE TABLE' ORDER BY 1`);
    const all: unknown[] = [];
    for (const { t } of tables) all.push([t, [...(await db.execute(sql`SELECT to_jsonb(x) AS row FROM ${sql.identifier(t)} x WHERE tenant_id = ${tenant} ORDER BY to_jsonb(x)::text`))]]);
    all.push([...(await db.execute(sql`SELECT to_jsonb(x) AS row FROM tenants x WHERE id = ${tenant}`))]);
    all.push([...(await db.execute(sql`SELECT type, payload FROM jobs WHERE payload ->> 'tenantId' = ${tenant} OR payload ->> 'productId' = ${ids.product!} ORDER BY id`))]);
    return JSON.stringify(all);
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubGlobal("fetch", async () => {
      throw new Error("no outside calls in this test");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await clear();
    me = await one(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`);
    other = await one(sql`INSERT INTO tenants (name, plan, status, contact_email, address) VALUES (${NAME}, 'pro', 'active', ${`${SECRET}@example.com`}, ${SECRET}) RETURNING id`);
    await fill(me, "mine");
    for (const channel of ["base", "ebay"]) {
      await db.execute(sql`INSERT INTO oauth_connections (tenant_id, channel, external_account_id, encrypted_token, expires_at) VALUES (${me}, ${channel}, 'mine', 'x', now() + interval '1 day')`);
    }
    ids = { ...(await fill(other, SECRET)), tenant: other };
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("gives nothing of another shop away, changes nothing there, and names no inner detail", async () => {
    const { numbered, plain } = routes();
    // The source is still read the way it is written: without this an empty list would pass.
    expect(numbered.length).toBeGreaterThan(60);
    expect(plain.length).toBeGreaterThan(50);
    const before = await everythingOf(other);
    const wrong: string[] = [];
    const done: string[] = [];
    const unread: string[] = [];
    const attack = async (method: string, path: string) => {
      const res = await call(me, method, path);
      const name = `${method} ${path.replace(/[0-9a-f-]{36}/g, "…")}`;
      if (res.body.includes(SECRET)) wrong.push(`${name} shows the other shop's data`);
      if (/failed query|select "|environment variable|not found for this tenant/i.test(res.body)) wrong.push(`${name} shows an inner error: ${res.body.slice(0, 120)}`);
      if (path.startsWith("/admin/ops/") && res.status !== 403) wrong.push(`${name} is open to a shop`);
      if (method !== "GET" && name.includes("…") && res.status < 300) done.push(name);
      if (name.includes("…") && !path.includes("/oauth/") && (res.status === 400 || res.status >= 500 || /not_connected|account_connected/.test(res.body))) unread.push(`${name} ${res.body}`);
      return res;
    };
    const last = numbered.filter(([, pattern]) => pattern.endsWith("/disconnect"));
    for (const [method, pattern] of numbered) if (!pattern.endsWith("/disconnect")) await attack(method, pathWith(pattern, ids));
    for (const [method, path] of plain) await attack(method, path);
    for (const [method, path] of [
      ["GET", `/admin/new-listings/${ids.listing}`],
      ["POST", `/admin/new-listings/${ids.listing}`],
      ["GET", `/admin/new-listings/${ids.listing}/ebay-check`],
      ["POST", `/admin/new-listings/${ids.listing}/ebay-answers`],
      ["POST", `/admin/new-listings/${ids.listing}/publish`],
      ["POST", `/admin/new-listings/${ids.listing}/discard`],
      ["DELETE", `/admin/templates/${ids.template}`],
    ] as const) {
      expect((await attack(method, path)).status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
    }
    for (const [method, pattern] of last) await attack(method, pathWith(pattern, ids));
    expect(wrong).toEqual([]);
    expect(await everythingOf(other)).toBe(before);
    // No "saved" for something that is not this shop's.
    expect(done).toEqual([]);
    // Each request got as far as looking for the number (EVERY_FIELD has what the route asks for).
    expect(unread).toEqual([]);
  }, 60_000);

  it("does show the other shop its own data through the same calls", async () => {
    // Proof that the check above can fail at all.
    for (const path of [`/admin/products/${ids.product}`, `/admin/products/${ids.product}/changes`, `/admin/products/${ids.product}/orders`, `/admin/sync-errors/${ids.error}`, `/admin/new-listings/${ids.listing}`, "/admin/audit-log", "/admin/orders", "/admin/sync/jobs"]) {
      const res = await call(other, "GET", path);
      expect([path, res.status, res.body.includes(SECRET)]).toEqual([path, 200, true]);
    }
  });

  it("answers a number that is none, and a body that is no JSON, as a mistake of the request", async () => {
    expect(await call(me, "GET", "/admin/products/cut-off-lin")).toMatchObject({ status: 404 });
    expect(await call(me, "POST", "/admin/products/cut-off-lin/purchase-info")).toMatchObject({ status: 404 });
    for (const text of ["{", "null", '"text"', "12"]) expect(await call(me, "PATCH", "/admin/tenant", text), text).toMatchObject({ status: 400 });
  });

  it("keeps an unknown cost unknown, and refuses what is no amount", async () => {
    const mine = await one(sql`SELECT id FROM product_master WHERE tenant_id = ${me}`);
    const cost = async (costJpy: unknown) => {
      const res = await call(me, "POST", `/admin/products/${mine}/purchase-info`, JSON.stringify({ costJpy }));
      return [res.status, (await db.execute<{ c: number | null }>(sql`SELECT cost_jpy AS c FROM product_master WHERE id = ${mine}`))[0]!.c];
    };
    expect(await cost(1234.6)).toEqual([200, 1235]);
    for (const bad of [-1, "3000", undefined, 9e12, {}]) expect(await cost(bad), String(bad)).toEqual([400, 1235]);
    expect(await cost(0)).toEqual([200, 0]);
    expect(await cost(null)).toEqual([200, null]);
    const config = async (body: object) => (await call(me, "POST", `/admin/products/${mine}/pricing-config`, JSON.stringify(body))).status;
    expect(await config({ shippingCostUsd: 12.5, targetMarginRatio: null })).toBe(200);
    expect([await config({ shippingCostUsd: -5 }), await config({ targetMarginRatio: "a" }), await config({})]).toEqual([400, 400, 400]);
  });
});
