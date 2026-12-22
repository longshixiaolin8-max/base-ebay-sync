import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./metrics.js", () => ({ emitSyncErrorMetric: () => undefined }));
const { resolveProductSyncErrors, resolveRecoveredSyncErrors } = await import("./observability.js");

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "recovered-errors-test";

describe.skipIf(!DATABASE_URL)("closing whole-run errors once a later run goes through (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let productId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    productId = (
      await db.execute<{ id: string }>(
        sql`INSERT INTO product_master (tenant_id, sku, title, price_jpy, source_channel, content_hash) VALUES (${tenantId}, 'base-1', 't', 100, 'base', 'h') RETURNING id`,
      )
    )[0]!.id;
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM sync_errors WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM product_master WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("closes only this tenant's open run failures of that kind on that channel", async () => {
    const add = (tenant: string, channel: string, code: string, product: string | null) =>
      db.execute(
        sql`INSERT INTO sync_errors (tenant_id, channel, product_id, error_code, error_message) VALUES (${tenant}, ${channel}, ${product}, ${code}, 'HTTP request timed out after 10000ms')`,
      );
    await add(tenantId, "base", "sales_poll_failed", null);
    await add(tenantId, "base", "sales_poll_failed", null);
    await add(tenantId, "ebay", "sales_poll_failed", null);
    await add(tenantId, "base", "product_fetch_failed", null);
    await add(tenantId, "base", "sales_poll_failed", productId);
    await add(otherTenantId, "base", "sales_poll_failed", null);

    expect(await resolveRecoveredSyncErrors(db, { tenantId, channel: "base", errorCode: "sales_poll_failed" })).toBe(2);
    const open = await db.execute<{ tenant_id: string; channel: string; error_code: string; product_id: string | null }>(
      sql`SELECT tenant_id, channel, error_code, product_id FROM sync_errors WHERE tenant_id IN (${tenantId}, ${otherTenantId}) AND NOT resolved ORDER BY channel, error_code`,
    );
    expect(open.map((e) => [e.tenant_id === tenantId, e.channel, e.error_code, e.product_id !== null]).sort()).toEqual(
      [
        [true, "base", "product_fetch_failed", false],
        [true, "base", "sales_poll_failed", true],
        [true, "ebay", "sales_poll_failed", false],
        [false, "base", "sales_poll_failed", false],
      ].sort(),
    );
    expect(await resolveRecoveredSyncErrors(db, { tenantId, channel: "base", errorCode: "sales_poll_failed" })).toBe(0);
  });

  it("closes one product's listed eBay failures once its send goes through, and nothing else", async () => {
    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
    const other = (
      await db.execute<{ id: string }>(
        sql`INSERT INTO product_master (tenant_id, sku, title, price_jpy, source_channel, content_hash) VALUES (${tenantId}, 'base-2', 't', 100, 'base', 'h') RETURNING id`,
      )
    )[0]!.id;
    const add = (product: string, channel: string, code: string) =>
      db.execute(sql`INSERT INTO sync_errors (tenant_id, channel, product_id, error_code, error_message) VALUES (${tenantId}, ${channel}, ${product}, ${code}, 'x')`);
    await add(productId, "ebay", "ebay_images_too_small");
    await add(productId, "ebay", "ebay_images_too_small");
    await add(productId, "ebay", "possible_double_sale");
    await add(productId, "base", "ebay_images_too_small");
    await add(other, "ebay", "ebay_images_too_small");

    expect(
      await resolveProductSyncErrors(db, { tenantId, productId, channel: "ebay", errorCodes: ["ebay_images_too_small", "ebay_publish_failed"] }),
    ).toBe(2);
    const open = await db.execute<{ product_id: string; channel: string; error_code: string }>(
      sql`SELECT product_id, channel, error_code FROM sync_errors WHERE tenant_id = ${tenantId} AND NOT resolved`,
    );
    expect(open.map((e) => [e.product_id === productId, e.channel, e.error_code]).sort()).toEqual(
      [
        [true, "ebay", "possible_double_sale"],
        [true, "base", "ebay_images_too_small"],
        [false, "ebay", "ebay_images_too_small"],
      ].sort(),
    );
    expect(await resolveProductSyncErrors(db, { tenantId, productId, channel: "ebay", errorCodes: [] })).toBe(0);
  });
});
