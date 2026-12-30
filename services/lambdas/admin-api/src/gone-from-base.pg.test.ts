import type { ExternalProduct } from "@ai-ec/core";
import { countManagedProducts, createDbClient, type Database, listCatalogProducts, listProductChanges, recordGoneFromBase, unarchiveProduct } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { putAwayGone } from "./gone-from-base.js";
import type { BaseItemAccess } from "./product-edit.js";
import { editStock } from "./product-stock.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "gone-from-base-test";

describe.skipIf(!DATABASE_URL)("putting away a product deleted on BASE (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenant: string;
  let other: string;
  let id: string;
  const getItem = vi.fn<() => Promise<ExternalProduct | null>>();
  const setStock = vi.fn<(n: number) => Promise<void>>();
  const editItem = vi.fn();
  const enqueueEbayUpdate = vi.fn();
  let connected = true;
  const deps = (t = tenant) => ({
    db,
    tenantId: t,
    actor: "owner@example.com",
    baseItem: async () => (connected ? ({ getItem, setStock, editItem } as unknown as BaseItemAccess) : null),
    enqueueEbayUpdate,
  });
  const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query))[0]!.id;
  const state = async () => (await db.execute<{ s: string }>(sql`SELECT p.status || ' ' || i.quantity AS s FROM product_master p JOIN inventory_master i ON i.product_id = p.id WHERE p.id = ${id}`))[0]!.s;
  const ebay = (status: string, externalId: string | null) =>
    db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${tenant}, ${id}, 'ebay', ${status}, ${externalId})
      ON CONFLICT (product_id, channel) DO UPDATE SET status = excluded.status, external_id = excluded.external_id`);
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["product_change_targets", "product_changes", "inventory_events", "inventory_master", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };

  beforeEach(async () => {
    db ??= createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    tenant = await one(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    other = await one(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    id = await one(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', '見本', 5000, 'h', 'active') RETURNING id`);
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenant}, ${id}, 2)`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, external_id) VALUES (${tenant}, ${id}, 'base', 'published', '100000001')`);
    await recordGoneFromBase(db, tenant, "100000001");
    connected = true;
    getItem.mockReset().mockResolvedValue(null);
    for (const m of [setStock, editItem, enqueueEbayUpdate]) m.mockReset();
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("frees the slot, writes nothing to BASE or eBay, and can be undone", async () => {
    const tab = async () => (await listCatalogProducts(db, tenant, { limit: 10, offset: 0, view: "gone" })).products.map((p) => p.sku);
    expect([await countManagedProducts(db, tenant), await tab()]).toEqual([1, ["base-100000001"]]);
    expect(await putAwayGone(deps(), id)).toEqual({ alreadyArchived: false, stockBefore: 2 });
    expect(await state()).toBe("archived 0");
    expect([await countManagedProducts(db, tenant), await tab()]).toEqual([0, []]);
    expect((await listProductChanges(db, tenant, id))[0]).toMatchObject({ fields: { stock: { before: 2, after: 0 } }, targets: [] });
    for (const m of [setStock, editItem, enqueueEbayUpdate]) expect(m).not.toHaveBeenCalled();

    expect(await putAwayGone(deps(), id)).toEqual({ alreadyArchived: true, stockBefore: 0 }); // pressed again
    expect(await unarchiveProduct(db, tenant, id, 20)).toMatchObject({ ok: true, restoredStatus: "sold_out" });
  });

  it("changes nothing when BASE has the item after all, does not answer, or is not connected", async () => {
    getItem.mockResolvedValue({ externalId: "100000001", quantity: 2 } as ExternalProduct);
    await expect(putAwayGone(deps(), id)).rejects.toMatchObject({ code: "still_on_base" });
    getItem.mockRejectedValue(new Error('BASE API error 400: {"error":"invalid_request","error_description":"\\u30a2\\u30af\\u30bb\\u30b9\\u30c8\\u30fc\\u30af\\u30f3\\u304c\\u7121\\u52b9\\u3067\\u3059\\u3002"}'));
    await expect(putAwayGone(deps(), id)).rejects.toMatchObject({ code: "base_unread", message: expect.stringContaining("何も変えていません") });
    // A stock edit says so too, where it was 「サーバーの不具合」 before.
    await expect(editStock(deps(), id, { seen: 2, stock: 1 })).rejects.toMatchObject({ code: "base_unread" });
    connected = false;
    await expect(putAwayGone(deps(), id)).rejects.toMatchObject({ code: "base_not_connected" });
    expect(await state()).toBe("active 2");
  });

  it("leaves what can still be bought on eBay, and what is being worked on", async () => {
    for (const status of ["published", "update_pending"]) {
      await ebay(status, "base-100000001");
      await expect(putAwayGone(deps(), id)).rejects.toMatchObject({ code: "on_ebay" });
    }
    await ebay("published", null); // the number not here yet
    await expect(putAwayGone(deps(), id)).rejects.toMatchObject({ code: "on_ebay" });
    await ebay("pending_approval", null);
    await db.execute(sql`INSERT INTO jobs (type, payload, status) VALUES ('ebay_publish', ${JSON.stringify({ tenantId: tenant, productId: id })}::jsonb, 'pending')`);
    await expect(putAwayGone(deps(), id)).rejects.toMatchObject({ code: "job_in_progress" });
    expect([getItem.mock.calls.length, await state()]).toEqual([0, "active 2"]);
    await db.execute(sql`UPDATE jobs SET status = 'completed' WHERE payload ->> 'productId' = ${id}`);
    await ebay("delisted", "base-100000001");
    expect(await putAwayGone(deps(), id)).toMatchObject({ alreadyArchived: false });
  });

  it("does not take another shop's product, or one made in this service", async () => {
    await expect(putAwayGone(deps(other), id)).rejects.toMatchObject({ code: "product_not_found" });
    await db.execute(sql`UPDATE product_master SET sku = 'app-NL0000000000000001', source_channel = 'ebay' WHERE id = ${id}`);
    await expect(putAwayGone(deps(), id)).rejects.toMatchObject({ code: "not_a_base_product" });
    expect(await state()).toBe("active 2");
  });
});
