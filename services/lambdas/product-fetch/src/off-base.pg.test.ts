import type { ExternalProduct } from "@ai-ec/core";
import { createDbClient, recordBaseVisibility, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { markGoneFromBase, reportDeletedOnBase, reportHiddenOnBase } from "./off-base.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "off-base-test";

/** Decision 212: hidden or deleted on BASE, still on sale on eBay. */
describe.skipIf(!DATABASE_URL)("an item taken off BASE while it is on eBay (real Postgres)", () => {
  let db: Database;
  let tenant: string;
  let other: string;
  const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const item = (externalId: string, hidden = false) => ({ externalId, title: "見本", descriptionHtml: "", priceJpy: 5000, quantity: 1, images: [], updatedAt: new Date(), ...(hidden ? { hidden } : {}) }) as ExternalProduct;
  async function add(owner: string, baseId: string, over: { status?: string; stock?: number } = {}) {
    const id = await one(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${owner}, ${`base-${baseId}`}, 'base', '見本', 5000, 'h') RETURNING id`);
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${owner}, ${id}, ${over.stock ?? 1})`);
    const status = over.status ?? "published";
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${owner}, ${id}, 'base', 'published', ${baseId}), (${owner}, ${id}, 'ebay', ${status}, ${status === "pending_approval" ? null : `base-${baseId}`})`);
    return id;
  }
  const notices = async () => (await db.execute<{ said: string }>(sql`SELECT p.sku || ' ' || e.error_code || (CASE WHEN e.resolved THEN ' closed' ELSE '' END) AS said FROM sync_errors e JOIN product_master p ON p.id = e.product_id WHERE e.tenant_id IN (${tenant}, ${other}) ORDER BY e.created_at, p.sku`)).map((r) => r.said);
  const setStock = (n: number) => db.execute(sql`UPDATE inventory_master SET quantity = ${n} WHERE tenant_id = ${tenant}`);
  const clear = async () => {
    for (const t of ["sync_errors", "inventory_master", "channel_listings", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  beforeEach(async () => {
    db ??= createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    tenant = await one(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    other = await one(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("says once that a hidden item is still on eBay, and stops when it is shown again", async () => {
    await add(tenant, "1");
    await add(tenant, "2", { status: "pending_approval" }); // not on eBay
    await add(tenant, "3", { stock: 0 }); // nobody can buy it
    await add(tenant, "4", { status: "delisted" });
    await add(other, "5");
    const page = (hidden: boolean) => ["1", "2", "3", "4", "5", "6"].map((id) => item(id, hidden));
    expect(await reportHiddenOnBase(db, tenant, page(true))).toEqual({ reported: 1, closed: 0 });
    expect(await reportHiddenOnBase(db, tenant, page(true))).toEqual({ reported: 0, closed: 0 });
    expect(await reportHiddenOnBase(db, tenant, [item("7", true)])).toEqual({ reported: 0, closed: 0 }); // another page
    expect(await notices()).toEqual(["base-1 base_item_hidden_live"]);
    expect(await reportHiddenOnBase(db, tenant, page(false))).toEqual({ reported: 0, closed: 1 });
    expect(await reportHiddenOnBase(db, tenant, page(true))).toEqual({ reported: 1, closed: 0 });
  });

  it("does not repeat itself to a seller who keeps the item on eBay only", async () => {
    await add(tenant, "1");
    await reportHiddenOnBase(db, tenant, [item("1", true)]);
    await db.execute(sql`UPDATE sync_errors SET resolved = true WHERE tenant_id = ${tenant}`);
    expect(await reportHiddenOnBase(db, tenant, [item("1", true)])).toEqual({ reported: 0, closed: 0 });
  });

  it("asks BASE about an item missing from the whole list, and speaks only when BASE does not have it", async () => {
    await add(tenant, "1");
    await add(tenant, "2");
    await add(tenant, "3");
    await add(tenant, "4", { stock: 0 });
    await add(other, "5");
    const ask = vi.fn(async (id: string) => (id === "3" ? item("3") : null)); // 3 moved between two pages
    expect(await reportDeletedOnBase(db, tenant, new Set(["1"]), ask)).toEqual({ reported: 1, closed: 0 });
    expect(ask.mock.calls).toEqual([["2"], ["3"]]);
    expect(await notices()).toEqual(["base-2 base_item_deleted_live"]);
    ask.mockClear();
    expect(await reportDeletedOnBase(db, tenant, new Set(["1", "3"]), ask)).toEqual({ reported: 0, closed: 0 });
    expect(ask).not.toHaveBeenCalled(); // already said

    await setStock(0);
    expect(await reportDeletedOnBase(db, tenant, new Set(["1", "3"]), ask)).toEqual({ reported: 0, closed: 1 });
    expect(await notices()).toEqual(["base-2 base_item_deleted_live closed"]);
  });

  it("keeps what BASE says of each item: shown, hidden, gone, and shown again (decision 283)", async () => {
    for (const id of ["1", "2", "3"]) await add(tenant, id, { status: "pending_approval" });
    await add(other, "1");
    await db.execute(sql`UPDATE channel_listings SET status = 'failed', last_error = '写真を送れませんでした' WHERE tenant_id = ${tenant} AND channel = 'base' AND external_id = '3'`);
    const said = async () => (await db.execute<{ s: string }>(sql`SELECT (CASE WHEN tenant_id = ${other} THEN 'other ' ELSE '' END) || external_id || ' ' || status || ' ' || coalesce(last_error, '-') AS s FROM channel_listings WHERE tenant_id IN (${tenant}, ${other}) AND channel = 'base' ORDER BY tenant_id = ${other}, external_id`)).map((r) => r.s);
    await recordBaseVisibility(db, tenant, [item("1", true), item("2"), item("3", true), item("9", true)]);
    const failed = "3 failed 写真を送れませんでした";
    expect(await said()).toEqual(["1 published hidden", "2 published -", failed, "other 1 published -"]);
    await recordBaseVisibility(db, tenant, []);
    await recordBaseVisibility(db, tenant, [item("1")]);
    expect(await said()).toEqual(["1 published -", "2 published -", failed, "other 1 published -"]);

    expect(await markGoneFromBase(db, tenant, new Set(["2"]), async () => undefined)).toBe(0); // may not ask now
    expect(await markGoneFromBase(db, tenant, new Set(["2"]), async (id) => item(id))).toBe(0); // BASE has it after all
    const ask = vi.fn(async () => null);
    expect(await markGoneFromBase(db, tenant, new Set(["2"]), ask)).toBe(1);
    expect(await markGoneFromBase(db, tenant, new Set(["2"]), ask)).toBe(0);
    expect(ask).toHaveBeenCalledTimes(1); // asked once
    expect(await said()).toEqual(["1 published gone", "2 published -", failed, "other 1 published -"]);
    await recordBaseVisibility(db, tenant, [item("1")]);
    expect((await said())[0]).toBe("1 published -");
  });

  it("says nothing when BASE does not answer or may not be asked, and stays within a few at a time", async () => {
    for (let i = 10; i < 34; i++) await add(tenant, String(i));
    await expect(reportDeletedOnBase(db, tenant, new Set(), async () => Promise.reject(new Error("BASE 500")))).rejects.toThrow("BASE 500");
    expect(await reportDeletedOnBase(db, tenant, new Set(), async () => undefined)).toEqual({ reported: 0, closed: 0 });
    expect(await notices()).toEqual([]);
    const rounds: number[] = [];
    for (let i = 0; i < 6; i++) rounds.push((await reportDeletedOnBase(db, tenant, new Set(), async () => null)).reported);
    expect(rounds).toEqual([5, 5, 5, 5, 0, 0]);
  });
});
