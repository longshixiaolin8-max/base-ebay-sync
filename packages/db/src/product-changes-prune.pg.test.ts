import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { isUndefinedTable, listProductChanges, pruneProductChanges, recordProductChange, settleChangeTarget } from "./product-changes.js";
import { productChanges, productMaster } from "./schema.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-changes-prune-test";

describe("isUndefinedTable", () => {
  it("finds Postgres' 42P01 however deep the driver wrapped it", () => {
    expect(isUndefinedTable({ code: "42P01" })).toBe(true);
    expect(isUndefinedTable(new Error("Failed query", { cause: { code: "42P01" } }))).toBe(true);
    expect(isUndefinedTable(new Error("connection reset"))).toBe(false);
    expect(isUndefinedTable(undefined)).toBe(false);
  });
});

describe.skipIf(!DATABASE_URL)("pruneProductChanges (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  const products: string[] = [];

  /** One change per call, a second apart, oldest first; settled as `status` on BASE. */
  async function change(productId: string, n: number, status: "applied" | "failed" | "pending" | "conflict" | null) {
    const id = await recordProductChange(db, {
      tenantId,
      productId,
      source: "admin",
      actor: "owner@example.com",
      fields: { priceJpy: { before: 1000 + n, after: 1001 + n } },
      baseContentHash: "h",
      channels: status === null ? [] : ["base"],
    });
    await db.update(productChanges).set({ createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)) }).where(eq(productChanges.id, id));
    if (status && status !== "pending") await settleChangeTarget(db, tenantId, id, "base", status, status === "applied" ? undefined : "x");
    return id;
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    for (const sku of ["prune-a", "prune-b"]) {
      const [p] = await db.insert(productMaster).values({ tenantId, sku, sourceChannel: "base", title: sku, priceJpy: 1000, contentHash: "h" }).returning({ id: productMaster.id });
      products.push(p!.id);
    }
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["product_change_targets", "product_changes", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("keeps each product's newest changes and every one still to settle; the targets go with their change", async () => {
    const [a, b] = products as [string, string];
    const old = [
      await change(a, 0, "applied"),
      await change(a, 1, "failed"), // can still be retried: kept
      await change(a, 2, null), // draft-only edit
      await change(a, 3, "pending"), // still on its way: kept
      await change(a, 4, "conflict"), // the seller may still look at it: kept
      await change(a, 5, "applied"),
    ];
    const newest = [await change(a, 6, "applied"), await change(a, 7, null), await change(a, 8, "applied")];
    const other = [await change(b, 0, "applied"), await change(b, 1, "applied")];

    expect(await pruneProductChanges(db, { keepPerProduct: 3, tenantId })).toBe(3);

    const left = (await listProductChanges(db, tenantId, a, 50)).map((c) => c.id);
    expect(left).toEqual([newest[2], newest[1], newest[0], old[4], old[3], old[1]]);
    expect((await listProductChanges(db, tenantId, b, 50)).map((c) => c.id)).toEqual([other[1], other[0]]); // under the limit
    const orphans = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM product_change_targets t WHERE t.tenant_id = ${tenantId} AND NOT EXISTS (SELECT 1 FROM product_changes c WHERE c.id = t.change_id)`,
    );
    expect(orphans[0]!.n).toBe(0);

    expect(await pruneProductChanges(db, { keepPerProduct: 3, tenantId })).toBe(0); // nothing more to do
  });
});
