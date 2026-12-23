import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./metrics.js", () => ({ emitSyncErrorMetric: () => undefined }));
const { NO_USABLE_IMAGES_PREFIX, photosNowFitEbay, resolveOutdatedPhotoErrors } = await import("./observability.js");

// The production case: eBay's picture server, stored at 1280x1280 ("MTI4MFgxMjgw"), once
// measured from the 400px thumbnail it serves.
const EBAY = (n: number) => `https://i.sandbox.ebayimg.com/00/s/MTI4MFgxMjgw/z/P${n}/$_1.JPG?set_id=8800005007`;
const SMALL = "https://base-ec2.akamaized.net/images/item/origin/small.jpg";
const BIG = "https://base-ec2.akamaized.net/images/item/origin/big.jpg";
const NEW = "https://base-ec2.akamaized.net/images/item/origin/not-measured.jpg";

describe("whether a product's photos now fit eBay", () => {
  it("knows the message the eBay sync leaves", () => {
    expect(NO_USABLE_IMAGES_PREFIX).toBe("eBayに載せられる写真がありません");
  });
  it("counts only photos whose size is known", () => {
    expect(photosNowFitEbay([EBAY(1), EBAY(2)], { [EBAY(1)]: [400, 400], [EBAY(2)]: [400, 400] })).toBe(true);
    expect(photosNowFitEbay([SMALL, BIG], { [SMALL]: [300, 300], [BIG]: [1280, 960] })).toBe(true);
    expect(photosNowFitEbay([SMALL], { [SMALL]: [300, 300] })).toBe(false);
    // Not measured yet, or unreadable: not proof of anything.
    expect(photosNowFitEbay([SMALL, NEW], { [SMALL]: [300, 300] })).toBe(false);
    expect(photosNowFitEbay([NEW], { [NEW]: null })).toBe(false);
    expect(photosNowFitEbay([], null)).toBe(false);
  });
});

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "outdated-photo-errors-test";

describe.skipIf(!DATABASE_URL)("closing photo errors the photos no longer bear out (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;

  const product = async (tenant: string, sku: string, images: string[], sizes: Record<string, [number, number] | null>) =>
    (
      await db.execute<{ id: string }>(
        sql`INSERT INTO product_master (tenant_id, sku, title, price_jpy, source_channel, content_hash, images, image_sizes)
            VALUES (${tenant}, ${sku}, 't', 100, 'ebay', 'h', ${JSON.stringify(images)}::jsonb, ${JSON.stringify(sizes)}::jsonb) RETURNING id`,
      )
    )[0]!.id;
  const tooSmall = (tenant: string, productId: string, code = "ebay_images_too_small") =>
    db.execute(
      sql`INSERT INTO sync_errors (tenant_id, channel, product_id, error_code, error_message) VALUES (${tenant}, 'ebay', ${productId}, ${code}, 'eBayに載せられる写真がありません。')`,
    );
  const openCodes = async (productId: string) =>
    (await db.execute<{ error_code: string }>(sql`SELECT error_code FROM sync_errors WHERE product_id = ${productId} AND NOT resolved ORDER BY error_code`)).map(
      (r) => r.error_code,
    );

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM sync_errors WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM channel_listings WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM product_master WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("closes the mismeasured and the fixed ones, keeps the true ones and other kinds and other shops", async () => {
    const mismeasured = await product(tenantId, "app-1", [EBAY(1), EBAY(2)], { [EBAY(1)]: [400, 400], [EBAY(2)]: [400, 400] });
    const replaced = await product(tenantId, "base-2", [SMALL, BIG], { [SMALL]: [300, 300], [BIG]: [1600, 1200] });
    const stillSmall = await product(tenantId, "base-3", [SMALL], { [SMALL]: [300, 300] });
    const notMeasured = await product(tenantId, "base-4", [NEW], {});
    const otherShop = await product(otherTenantId, "app-5", [EBAY(5)], { [EBAY(5)]: [400, 400] });
    await tooSmall(tenantId, mismeasured);
    await tooSmall(tenantId, mismeasured);
    await tooSmall(tenantId, mismeasured, "ebay_publish_failed");
    await tooSmall(tenantId, replaced);
    await tooSmall(tenantId, stillSmall);
    await tooSmall(tenantId, notMeasured);
    await tooSmall(otherTenantId, otherShop);

    const listing = (productId: string, lastError: string | null) =>
      db.execute(
        sql`INSERT INTO channel_listings (tenant_id, product_id, channel, status, last_error) VALUES (${tenantId}, ${productId}, 'ebay', 'pending_approval', ${lastError})`,
      );
    await listing(mismeasured, "eBayに載せられる写真がありません。BASEの写真8枚がすべて小さすぎます。");
    await listing(stillSmall, "eBayに載せられる写真がありません。写真1枚がすべて小さすぎます。");
    await listing(replaced, "価格が下限を下回るため保留しています。");
    const lastError = async (productId: string) =>
      (await db.execute<{ last_error: string | null }>(sql`SELECT last_error FROM channel_listings WHERE product_id = ${productId}`))[0]!.last_error;

    expect(await resolveOutdatedPhotoErrors(db, tenantId)).toBe(3);
    // The same message on the eBay listing goes with it; any other message stays.
    expect(await lastError(mismeasured)).toBeNull();
    expect(await lastError(stillSmall)).toContain("写真1枚");
    expect(await lastError(replaced)).toBe("価格が下限を下回るため保留しています。");
    expect(await openCodes(mismeasured)).toEqual(["ebay_publish_failed"]);
    expect(await openCodes(replaced)).toEqual([]);
    expect(await openCodes(stillSmall)).toEqual(["ebay_images_too_small"]);
    expect(await openCodes(notMeasured)).toEqual(["ebay_images_too_small"]);
    expect(await openCodes(otherShop)).toEqual(["ebay_images_too_small"]);
    // Nothing left to close: the second call does nothing. Every shop: the other shop's goes too.
    expect(await resolveOutdatedPhotoErrors(db, tenantId)).toBe(0);
    expect(await resolveOutdatedPhotoErrors(db, null)).toBe(1);
    expect(await openCodes(otherShop)).toEqual([]);
  });
});
