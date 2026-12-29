/** A shop that cancelled, whose login eBay no longer takes: tried every hour (real Postgres, fake eBay). */
import type { ChannelAdapter } from "@ai-ec/core";
import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getValidAccessToken: async () => "token",
  listConnectedAccountIds: async () => ["account"],
}));
const { offboardTenant } = await import("./handler.js");

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "offboarding-lost-login-test";
const LOST = 'eBay API error 400: {"error":"invalid_grant","error_description":"the provided authorization refresh token is invalid or was issued to another client"}';

describe.skipIf(!DATABASE_URL)("taking the listings of a cancelled shop down (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let asked: string[];
  /** SKU -> what eBay answers instead of ending it. */
  let refusals: Record<string, string>;
  const ebay = {
    delistProduct: async (_token: string, sku: string) => {
      asked.push(sku);
      const refusal = refusals[sku] ?? refusals["*"];
      if (refusal) throw new Error(refusal);
    },
  } as unknown as ChannelAdapter;
  const hour = () => offboardTenant(db, { ebay }, tenantId);
  const notices = async () => (await db.execute<{ sku: string | null; resolved: boolean }>(sql`SELECT p.sku, e.resolved FROM sync_errors e LEFT JOIN product_master p ON p.id = e.product_id WHERE e.tenant_id = ${tenantId} ORDER BY p.sku`)).map((r) => [r.sku, r.resolved]);
  const finished = async () => (await db.execute<{ at: Date | null }>(sql`SELECT marketplace_offboarded_at AS at FROM tenants WHERE id = ${tenantId}`))[0]!.at !== null;
  const clear = async () => {
    for (const t of ["sync_errors", "audit_log", "channel_listings", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    await clear();
    asked = [];
    refusals = {};
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, status) VALUES (${NAME}, 'canceled') RETURNING id`))[0]!.id;
    for (const sku of ["base-100000001", "base-100000002", "base-100000003"]) {
      const [p] = await db.execute<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status) VALUES (${tenantId}, ${sku}, 'base', ${sku}, 5000, 'h', 'active') RETURNING id`);
      await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status) VALUES (${tenantId}, ${p!.id}, 'ebay', ${sku}, 'published')`);
    }
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("asks once an hour and keeps one notice, not one per listing and hour", async () => {
    refusals = { "*": LOST };
    for (let i = 0; i < 3; i++) await hour();
    expect(asked).toHaveLength(3);
    expect(await notices()).toEqual([[null, false]]);
    expect(await finished()).toBe(false);
  });

  it("finishes and closes the notice once the login is taken again", async () => {
    refusals = { "*": LOST };
    await hour();
    refusals = {};
    await hour();
    expect(await notices()).toEqual([[null, true]]);
    expect(await finished()).toBe(true);
  });

  it("takes the others down when one listing is refused, and says that one once until it goes", async () => {
    refusals = { "base-100000002": 'eBay API error 409: {"errors":[{"errorId":25002,"message":"An auction with bids cannot be ended"}]}' };
    await hour();
    await hour();
    expect([...asked].sort()).toEqual(["base-100000001", "base-100000002", "base-100000002", "base-100000003"]);
    expect(await notices()).toEqual([["base-100000002", false]]);
    expect(await finished()).toBe(false);
    refusals = {};
    await hour();
    expect(await notices()).toEqual([["base-100000002", true]]);
    expect(await finished()).toBe(true);
  });
});
