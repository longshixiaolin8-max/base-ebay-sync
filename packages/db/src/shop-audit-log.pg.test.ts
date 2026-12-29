import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { aiListingDraft, auditLog } from "./schema.js";
import { listShopAuditLog } from "./shop-audit-log.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "shop-audit-log-test";

describe.skipIf(!DATABASE_URL)("listShopAuditLog (real Postgres)", () => {
  let db: Database;
  let shop: string;
  let other: string;
  const clear = async () => {
    await db.delete(auditLog).where(eq(auditLog.entityId, NAME));
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    const made = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}), (${NAME}) RETURNING id`);
    [shop, other] = [made[0]!.id, made[1]!.id];
    const entry = (tenantId: string | null, action: string, minutesAgo: number, actor = "x") => ({ tenantId, actor, action, entityType: "t", entityId: NAME, createdAt: new Date(Date.now() - minutesAgo * 60_000) });
    await db.insert(auditLog).values([
      entry(shop, "first", 3),
      entry(shop, "second", 2),
      entry(other, "theirs", 1),
      entry(null, "password_reset", 0, "password-reset:someone@example.com"),
      entry(null, "dlq_redrive_started", 0),
    ]);
  });
  afterAll(async () => {
    if (!db) return;
    expect(await db.select().from(auditLog).where(inArray(auditLog.tenantId, [shop, other]))).toHaveLength(3);
    await clear();
    await db.$client.end();
  });

  it("shows a shop its own records, newest first, and never another shop's or the platform's", async () => {
    expect((await listShopAuditLog(db, shop)).map((e) => e.action)).toEqual(["second", "first"]);
    expect((await listShopAuditLog(db, shop, { limit: 1 })).map((e) => e.action)).toEqual(["second"]);
    expect(JSON.stringify(await listShopAuditLog(db, other))).not.toContain("someone@example.com");
  });

  it("finds a product's own records behind any number of newer ones, and never another shop's", async () => {
    const made = async (tenantId: string, sku: string) => {
      const [p] = await db.execute<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenantId}, ${sku}, 'base', '見本', 100, 'h') RETURNING id`);
      const [d] = await db.insert(aiListingDraft).values({ tenantId, productId: p!.id, titleEn: "t", descriptionHtmlEn: "d", categoryCandidates: [], itemSpecifics: {}, confidenceFlags: {}, condition: "USED_GOOD", sourceContentHash: "h" }).returning({ id: aiListingDraft.id });
      return { product: p!.id, draft: d!.id };
    };
    const [mine, sister, theirs] = [await made(shop, "base-100000011"), await made(shop, "base-100000012"), await made(other, "base-100000011")];
    const old = new Date(Date.now() - 86_400_000);
    const entry = (tenantId: string, entityType: string, entityId: string, action: string, createdAt = old) => ({ tenantId, actor: "x", action, entityType, entityId, createdAt });
    await db.insert(auditLog).values([
      entry(shop, "product", mine.product, "made"),
      entry(shop, "ai_listing_draft", mine.draft, "english", new Date(old.getTime() + 1000)),
      // The same number under another kind is something else.
      entry(shop, "order", mine.product, "order"),
      entry(other, "product", theirs.product, "theirs"),
      ...Array.from({ length: 205 }, (_, i) => entry(shop, "product", sister.product, "newer", new Date(old.getTime() + 2000 + i))),
    ]);
    try {
      const of = async (tenantId: string, productId: string, limit?: number) => (await listShopAuditLog(db, tenantId, { productId, limit })).map((e) => e.action);
      expect(await of(shop, mine.product)).toEqual(["english", "made"]);
      expect(await of(shop, mine.product, 1)).toEqual(["english"]);
      expect(await of(shop, theirs.product)).toEqual([]);
      for (const none of ["", "base-100000011", "' OR 1=1 --"]) expect(await of(shop, none), none).toEqual([]);
      expect(await listShopAuditLog(db, shop)).toHaveLength(200);
    } finally {
      const ids = [mine, sister, theirs].flatMap((x) => [x.product, x.draft]);
      await db.delete(auditLog).where(inArray(auditLog.entityId, ids));
      await db.execute(sql`DELETE FROM product_master WHERE tenant_id IN (${shop}, ${other})`);
    }
  });

  it("names the product an entry is about, only when it is this shop's own", async () => {
    const product = async (tenantId: string, sku: string, title: string) =>
      (await db.execute<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash) VALUES (${tenantId}, ${sku}, 'base', ${title}, 100, 'h') RETURNING id`))[0]!.id;
    const mine = await product(shop, "base-100000001", "見本の腕輪");
    const theirs = await product(other, "base-100000002", "ほかの店の品");
    const order = (
      await db.execute<{ id: string }>(
        sql`INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, placed_at) VALUES (${shop}, ${mine}, 'base', ${NAME}, 1, now()) RETURNING id`,
      )
    )[0]!.id;
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    const entry = (entityType: string, entityId: string, minutes: number, actor = "x") => ({ tenantId: shop, actor, action: entityType, entityType, entityId, createdAt: at(minutes) });
    await db.insert(auditLog).values([
      entry("product", mine, 5),
      entry("order", order, 4),
      entry("product", theirs, 3),
      // Not an id of ours: must not break the query on uuid columns.
      entry("product", "gone", 2),
      entry("order", mine, 1, "operator:someone@example.com"),
    ]);
    try {
      const got = await listShopAuditLog(db, shop, { limit: 5 });
      expect(got.map((e) => [e.action, e.productTitle])).toEqual([
        ["product", "見本の腕輪"],
        ["order", "見本の腕輪"],
        ["product", null],
        ["product", null],
        ["order", null],
      ]);
      // The person who runs the service is not named to a shop.
      expect(got[4]!.actor).toBe("operator:");
      expect(got[0]!.actor).toBe("x");
    } finally {
      await db.delete(auditLog).where(inArray(auditLog.entityId, [mine, theirs, order, "gone"]));
      await db.execute(sql`DELETE FROM orders WHERE id = ${order}`);
      await db.execute(sql`DELETE FROM product_master WHERE id IN (${mine}, ${theirs})`);
    }
  });

  it("shows one line a day for a site that was left alone every minute, for each thing it was about", async () => {
    const [quiet] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    // 00:30 in Japan on 28 December, so that the day before is another day there and the same one in UTC.
    const midnight = Date.UTC(2026, 11, 27, 15, 30);
    const at = (minutesAgo: number, action: string, entityId: string) => ({ tenantId: quiet!.id, actor: "x", action, entityType: "channel", entityId, createdAt: new Date(midnight - minutesAgo * 60_000) });
    await db.insert(auditLog).values([
      ...Array.from({ length: 60 }, (_, i) => at(i, "channel_isolated_skip", "ebay")),
      ...Array.from({ length: 5 }, (_, i) => at(i, "channel_isolated_skip", "base")),
      ...Array.from({ length: 3 }, (_, i) => at(70 + i, "product_edited", "p")),
    ]);
    const shown = (await listShopAuditLog(db, quiet!.id, { limit: 6 })).map((e) => `${e.action} ${e.entityId} ${(midnight - e.createdAt.getTime()) / 60_000}`);
    await db.delete(auditLog).where(eq(auditLog.tenantId, quiet!.id));
    expect(shown.slice(0, 2).sort()).toEqual(["channel_isolated_skip base 0", "channel_isolated_skip ebay 0"]);
    expect(shown.slice(2)).toEqual(["channel_isolated_skip ebay 31", "product_edited p 70", "product_edited p 71", "product_edited p 72"]);
  });
});
