import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { forgetGoneCandidates, getImportSelection, isLeftOutBaseProduct, listProductCandidates, recordProductCandidates, setCandidatePinned, unimportProduct } from "./product-selection.js";

/** Real-Postgres test (skipped without DATABASE_URL, always run in CI). */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("V17 product selection (real Postgres)", () => {
  let db: Database;
  let tenantId: string;

  const product = async (sku: string, extra: { listedOnEbay?: boolean; ordered?: boolean } = {}) => {
    const [p] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, images)
          VALUES (${tenantId}, ${sku}, 'base', ${`title ${sku}`}, 1200, 'h', '["https://img/1.jpg"]'::jsonb) RETURNING id`,
    );
    const id = p!.id;
    await db.execute(sql`INSERT INTO inventory_master (tenant_id, product_id, quantity) VALUES (${tenantId}, ${id}, 3)`);
    await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status)
      VALUES (${tenantId}, ${id}, 'base', ${sku.replace("base-", "")}, 'published')`);
    if (extra.listedOnEbay) {
      await db.execute(sql`INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status)
        VALUES (${tenantId}, ${id}, 'ebay', 'e-1', 'published')`);
    }
    if (extra.ordered) {
      await db.execute(sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, placed_at)
        VALUES (${tenantId}, ${id}, 'base', ${`o-${sku}`}, 1, 'PAID', now())`);
    }
    return id;
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const [t] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('selection-test') RETURNING id`);
    tenantId = t!.id;
  });

  afterAll(async () => {
    for (const table of ["product_candidates", "orders", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
    await db.$client.end();
  });

  it("records candidates idempotently, pins them, and turns selection on once anything is pinned", async () => {
    const c = (sku: string, title: string) => ({ sku, externalId: sku.slice(5), title, priceJpy: 800, imageUrl: null, quantity: 1 });
    await recordProductCandidates(db, tenantId, [c("base-10", "a"), c("base-11", "b")]);
    await recordProductCandidates(db, tenantId, [c("base-10", "a renamed")]);
    expect((await getImportSelection(db, tenantId)).selective).toBe(false);

    expect(await setCandidatePinned(db, tenantId, "base-11", true)).toBe(true);
    expect(await setCandidatePinned(db, tenantId, "base-404", true)).toBe(false);
    const sel = await getImportSelection(db, tenantId);
    expect(sel).toEqual({ selective: true, pinned: new Set(["base-11"]) });

    const list = await listProductCandidates(db, tenantId);
    expect(list).toMatchObject({ total: 2, pinned: 1 });
    expect(list.candidates[0]!.sku).toBe("base-11"); // pinned first

    expect(await isLeftOutBaseProduct(db, tenantId, "10")).toBe(true);
    // Picked: it is about to be read in, so a sale of it waits instead of being let go.
    expect(await isLeftOutBaseProduct(db, tenantId, "11")).toBe(false);
    expect(await isLeftOutBaseProduct(db, tenantId, "1")).toBe(false);
    expect(await isLeftOutBaseProduct(db, "00000000-0000-4000-8000-000000000000", "10")).toBe(false);
    expect(list.candidates.find((x) => x.sku === "base-10")!.title).toBe("a renamed");
  });

  it("finds one of many by name or number, and counts what was found apart from all", async () => {
    const c = (sku: string, title: string) => ({ sku, externalId: sku.slice(5), title, priceJpy: 800, imageUrl: null, quantity: 1 });
    await recordProductCandidates(db, tenantId, [c("base-31", "銀のリング 100%"), c("base-32", "銀のブローチ"), c("base-33", "金のリング")]);
    const find = async (typed?: string, limit?: number) => {
      const r = await listProductCandidates(db, tenantId, typed, limit);
      return [r.candidates.map((x) => x.sku).sort(), r.found, r.total];
    };
    const all = (await find())[2] as number;
    expect((await find())[1]).toBe(all);
    expect(await find("りんぐ")).toEqual([["base-31", "base-33"], 2, all]);
    expect(await find("銀 リング")).toEqual([["base-31"], 1, all]);
    expect(await find("%")).toEqual([["base-31"], 1, all]);
    expect(await find("base-32")).toEqual([["base-32"], 1, all]);
    expect(await find("無い名前")).toEqual([[], 0, all]);
    expect((await find("リング", 1)).slice(1)).toEqual([2, all]);
  });

  it("lets go of candidates BASE no longer lists or that are products already, so an old pick stops nothing", async () => {
    const c = (sku: string) => ({ sku, externalId: sku.slice(5), title: sku, priceJpy: 800, imageUrl: null, quantity: 1 });
    const left = async () => (await listProductCandidates(db, tenantId)).candidates.map((x) => x.sku).sort();
    await db.execute(sql`DELETE FROM product_candidates WHERE tenant_id = ${tenantId}`);
    const hoursAgo = (n: number) => new Date(Date.now() - n * 3600_000);
    await recordProductCandidates(db, tenantId, [c("base-41"), c("base-42")], hoursAgo(3));
    await recordProductCandidates(db, tenantId, [c("base-43"), c("base-44")]);
    await setCandidatePinned(db, tenantId, "base-41", true);
    expect(await forgetGoneCandidates(db, tenantId, new Set())).toBe(0); // an empty answer says nothing
    expect(await forgetGoneCandidates(db, "00000000-0000-4000-8000-000000000000", new Set(["1"]))).toBe(0);
    // 41 is gone; 42 is still listed; 43 was seen a moment ago (slipped between two pages).
    expect(await forgetGoneCandidates(db, tenantId, new Set(["42", "44"]))).toBe(1);
    expect(await left()).toEqual(["base-42", "base-43", "base-44"]);
    expect((await getImportSelection(db, tenantId)).pinned.size).toBe(0);
    await product("base-44"); // taken in another way
    expect(await forgetGoneCandidates(db, tenantId, new Set(["42", "43", "44"]))).toBe(1);
    expect(await left()).toEqual(["base-42", "base-43"]);
  });

  it("takes a never-listed product back out to the candidates, and refuses one that is live or sold", async () => {
    const free = await product("base-20");
    const onEbay = await product("base-21", { listedOnEbay: true });
    const sold = await product("base-22", { ordered: true });

    expect(await unimportProduct(db, tenantId, onEbay)).toEqual({ ok: false, error: "listed_elsewhere" });
    expect(await unimportProduct(db, tenantId, sold)).toEqual({ ok: false, error: "has_orders" });

    expect(await unimportProduct(db, tenantId, free)).toEqual({ ok: true, sku: "base-20" });
    const [gone] = await db.execute<{ n: string }>(sql`SELECT count(*)::text AS n FROM product_master WHERE id = ${free}`);
    expect(gone!.n).toBe("0");
    const back = (await listProductCandidates(db, tenantId)).candidates.find((x) => x.sku === "base-20");
    expect(back).toMatchObject({ externalId: "20", title: "title base-20", imageUrl: "https://img/1.jpg", quantity: 3, pinnedAt: null });
    const [mode] = await db.execute<{ m: boolean }>(sql`SELECT product_selection_mode AS m FROM tenants WHERE id = ${tenantId}`);
    expect(mode!.m).toBe(true);
  });
});
