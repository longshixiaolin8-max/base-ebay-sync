import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { baseItemsToLeaveAlone, listListingPhotoCleanup } from "./new-listings.js";
import { hasPendingChange, recordChangeFromBase } from "./product-changes.js";
import { productMaster } from "./schema.js";
import { resetV2TableCache, v2TableReady } from "./v2-tables.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "v2-tables-test";

/**
 * A merge to main deploys at once; the V2 migrations (0038-0040) are applied later, with the
 * operator's approval. In between, the BASE import and the daily cleanup must work as before.
 */
describe.skipIf(!DATABASE_URL)("V2 tables before their migration (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'standard', 'active') RETURNING id`))[0]!.id;
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku: "base-v2t-1", sourceChannel: "base", title: "t", priceJpy: 1000, contentHash: "h" })
      .returning({ id: productMaster.id });
    productId = p!.id;
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
  });

  it("the BASE import's checks and the photo cleanup run without the tables, leaving the transaction usable", async () => {
    resetV2TableCache();
    const seen: unknown[] = [];
    // DDL is transactional: the tables are hidden only inside this transaction, then restored.
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`ALTER TABLE product_change_targets RENAME TO product_change_targets_v2t`);
        await tx.execute(sql`ALTER TABLE product_changes RENAME TO product_changes_v2t`);
        await tx.execute(sql`ALTER TABLE new_listings RENAME TO new_listings_v2t`);
        const t = tx as unknown as Database;
        seen.push(await v2TableReady(t, "new_listings"));
        seen.push(await hasPendingChange(t, tenantId, productId, "base"));
        seen.push(
          await recordChangeFromBase(t, {
            tenantId,
            productId,
            before: { title: "t", descriptionJa: "", priceJpy: 1000 },
            after: { title: "t2", descriptionJa: "", priceJpy: 1000 },
            baseContentHash: "h2",
          }),
        );
        // The product check still runs: an item already imported is left alone, a new one is not.
        seen.push([...(await baseItemsToLeaveAlone(t, tenantId, [{ externalId: "v2t-1" }, { externalId: "v2t-2" }]))]);
        seen.push(await listListingPhotoCleanup(t));
        // No statement failed, so the transaction is still usable.
        seen.push((await tx.execute<{ one: number }>(sql`select 1 as one`))[0]!.one);
        tx.rollback();
      }),
    ).rejects.toThrow();
    expect(seen).toEqual([false, false, null, ["v2t-1"], [], 1]);
  });

  it("finds the tables once they exist and remembers it", async () => {
    resetV2TableCache();
    expect(await v2TableReady(db, "product_changes")).toBe(true);
    expect(await v2TableReady(db, "listing_templates")).toBe(true);
    expect(await hasPendingChange(db, tenantId, productId, "base")).toBe(false);
  });
});
