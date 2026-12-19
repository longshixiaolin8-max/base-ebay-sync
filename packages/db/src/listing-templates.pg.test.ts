import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import {
  countOtherListingTemplates,
  deleteListingTemplate,
  hasListingTemplate,
  listListingTemplates,
  recentBaseDescriptions,
  saveListingTemplate,
} from "./listing-templates.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "listing-templates-test";

describe.skipIf(!DATABASE_URL)("listing templates (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM listing_templates WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM listing_templates WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM product_master WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("keeps one template per channel and category, replacing on save, per tenant", async () => {
    const first = await saveListingTemplate(db, tenantId, "base", "", "発送は3営業日以内です。");
    const again = await saveListingTemplate(db, tenantId, "base", "", "発送は2営業日以内です。");
    expect(again.id).toBe(first.id);
    await saveListingTemplate(db, tenantId, "ebay", "", "Ships from Japan.");
    await saveListingTemplate(db, tenantId, "ebay", "139973", "Region: Japan.");
    await saveListingTemplate(db, otherTenantId, "base", "", "他店");

    const all = await listListingTemplates(db, tenantId);
    expect(all.map((t) => [t.channel, t.ebayCategoryId, t.body])).toEqual([
      ["base", "", "発送は2営業日以内です。"],
      ["ebay", "", "Ships from Japan."],
      ["ebay", "139973", "Region: Japan."],
    ]);
    expect((await listListingTemplates(db, tenantId, "ebay")).length).toBe(2);
    expect(await countOtherListingTemplates(db, tenantId, "ebay", "139973")).toBe(2);
    expect(await countOtherListingTemplates(db, tenantId, "ebay", "1")).toBe(3);

    expect(await deleteListingTemplate(db, otherTenantId, first.id)).toBe(false);
    expect(await deleteListingTemplate(db, tenantId, first.id)).toBe(true);
    expect((await listListingTemplates(db, tenantId)).length).toBe(2);
  });

  it("tells whether this shop (and only this shop) has saved a template", async () => {
    expect(await hasListingTemplate(db, tenantId)).toBe(false);
    await saveListingTemplate(db, otherTenantId, "base", "", "他店");
    expect(await hasListingTemplate(db, tenantId)).toBe(false);
    await saveListingTemplate(db, tenantId, "ebay", "", "Ships from Japan.");
    expect(await hasListingTemplate(db, tenantId)).toBe(true);
  });

  it("reads only this shop's non-empty BASE descriptions", async () => {
    for (const [t, sku, d] of [
      [tenantId, "a", "説明A"],
      [tenantId, "b", ""],
      [otherTenantId, "c", "他店の説明"],
    ] as const) {
      await db.execute(
        sql`INSERT INTO product_master (tenant_id, sku, title, description_ja, price_jpy, source_channel, content_hash) VALUES (${t}, ${sku}, 't', ${d}, 100, 'base', 'h')`,
      );
    }
    expect(await recentBaseDescriptions(db, tenantId)).toEqual(["説明A"]);
  });
});
