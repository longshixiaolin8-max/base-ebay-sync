import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { listCustomerUse } from "./customer-use.js";
import { listTenantsOpsSummary } from "./tenants.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "customer-use-test";
const NOW = new Date("2031-04-30T16:00:00Z"); // already May in Japan

describe.skipIf(!DATABASE_URL)("what each contract used (real Postgres)", () => {
  let db: Database;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const q = db.$client;
    for (const [key, status, sub] of [["paid", "active", "sub_x"], ["again", "trialing", null], ["other", "canceled", "sub_y"], ["waiting", "pending_payment", null]] as const) {
      const [t] = await q`INSERT INTO tenants (name, plan, status, stripe_subscription_id) VALUES (${`${NAME}-${key}`}, 'standard', ${status}, ${sub}) RETURNING id`;
      ids[key] = t!.id as string;
    }
    const product = async (key: string, sku: string, status: string, quantity: number) => {
      const [p] = await q`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, images, status, content_hash)
        VALUES (${ids[key]!}, ${sku}, 'base', 'x', '', 100, '[]'::jsonb, ${status}, 'h') RETURNING id`;
      await q`INSERT INTO inventory_master (tenant_id, product_id, quantity, version, sold_out) VALUES (${ids[key]!}, ${p!.id}, ${quantity}, 0, false)`;
    };
    await product("paid", "base-990000001", "active", 1);
    await product("paid", "base-990000002", "archived", 0); // sold and put away: no slot
    await product("paid", "base-990000003", "archived", 2); // still for sale: counted
    await product("again", "base-990000001", "draft", 1);
    await product("other", "base-990000009", "draft", 1);
    await product("other", "app-NL990000001", "draft", 1);
    const count = (key: string, metric: string, at: string, n: number) => q`INSERT INTO usage_counters (tenant_id, metric, period_start, count) VALUES (${ids[key]!}, ${metric}, ${at}, ${n})`;
    await count("paid", "ai_generation", "2031-04-01T00:00:00Z", 12);
    await count("paid", "ai_cost_mjpy", "2031-04-01T00:00:00Z", 3456);
    await count("paid", "ebay_sync", "2031-04-01T00:00:00Z", 7);
    await count("paid", "photo_upload", "2031-04-30T15:00:00Z", 9);
    // Other periods are not this month.
    await count("paid", "ai_generation", "2031-03-01T00:00:00Z", 999);
    await count("paid", "photo_upload", "2031-03-31T15:00:00Z", 999);
  });

  afterAll(async () => {
    if (!db) return;
    const q = db.$client;
    for (const table of ["sync_errors", "usage_counters", "inventory_master", "product_master"]) {
      await q`DELETE FROM ${q(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name LIKE ${`${NAME}%`})`;
    }
    await q`DELETE FROM tenants WHERE name LIKE ${`${NAME}%`}`;
    await q.end();
  });

  const mine = async () => (await listCustomerUse(db, NOW)).filter((r) => r.name.startsWith(NAME));

  it("reads each shop's own month, products as the plan counts them, and the contract", async () => {
    const rows = await mine();
    expect(rows.find((r) => r.id === ids.paid)).toMatchObject({
      status: "active", contracted: true, products: 2, aiGenerations: 12, aiCostMilliJpy: 3456, ebaySyncs: 7, photos: 9,
    });
    expect(rows.find((r) => r.id === ids.other)).toMatchObject({ contracted: true, products: 2, aiGenerations: 0, photos: 0 });
    // Never got past the first payment page: not a customer.
    expect(rows.some((r) => r.id === ids.waiting)).toBe(false);
  });

  it("finds one BASE shop behind two contracts, and only that", async () => {
    const rows = await mine();
    expect(rows.find((r) => r.id === ids.again)!.sameShopAs).toEqual([`${NAME}-paid`]);
    expect(rows.find((r) => r.id === ids.paid)!.sameShopAs).toEqual([`${NAME}-again`]);
    expect(rows.find((r) => r.id === ids.other)!.sameShopAs).toEqual([]);
  });

  it("the shop list shows open errors of a day, the stopped channel and the last sign of life", async () => {
    const q = db.$client;
    const err = (key: string, ago: string, message: string, resolved = false) =>
      q`INSERT INTO sync_errors (tenant_id, channel, error_code, error_message, resolved, created_at) VALUES (${ids[key]!}, 'ebay', 'x', ${message}, ${resolved}, now() - ${ago}::interval)`;
    await err("paid", "1 minute", "no oauth connection stored for ebay");
    await err("paid", "2 hours", "other", true);
    await err("other", "3 days", "old");
    const rows = (await listTenantsOpsSummary(db)).filter((r) => r.name.startsWith(NAME));
    expect(rows.find((r) => r.id === ids.paid)).toMatchObject({ unresolvedErrorCount24h: 1, isolatedChannels: ["ebay"] });
    const other = rows.find((r) => r.id === ids.other)!;
    expect(other).toMatchObject({ unresolvedErrorCount24h: 0, isolatedChannels: [] });
    expect(Date.now() - Date.parse(other.lastActivityAt!)).toBeGreaterThan(2 * 86_400_000);
    expect(rows.find((r) => r.id === ids.again)).toMatchObject({ lastActivityAt: null });
  });
});
