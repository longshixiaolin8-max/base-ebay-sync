import { appProductContentHash, channelListings, createDbClient, listProductChanges, productMaster, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseItemAccess } from "./product-edit.js";
import { APP_PHOTOS_ON_BASE_MESSAGE, editProductPhotos, PHOTOS_ON_BASE_MESSAGE, validatePhotoOrderEdit } from "./product-photos.js";

const P = ["https://i.ebayimg.com/a.jpg", "https://i.ebayimg.com/b.jpg", "https://i.ebayimg.com/c.jpg"];

describe("validatePhotoOrderEdit", () => {
  it("takes two lists of https photo links, and refuses anything else in Japanese", () => {
    expect(validatePhotoOrderEdit({ seen: P, images: [P[1]] })).toEqual({ seen: P, images: [P[1]] });
    expect(() => validatePhotoOrderEdit({ seen: P })).toThrow("読み込み直して");
    expect(() => validatePhotoOrderEdit({ seen: P, images: ["http://x/a.jpg"] })).toThrow("読み込み直して");
    expect(() => validatePhotoOrderEdit(null)).toThrow("読み込み直して");
  });
});

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-photos-api-test";

describe.skipIf(!DATABASE_URL)("editProductPhotos (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  const baseItem = vi.fn<(id: string) => Promise<BaseItemAccess | null>>();
  const enqueueEbayUpdate = vi.fn<(productId: string, changeId: string | null) => Promise<void>>();
  const deps = () => ({ db, tenantId, actor: "owner@example.com", baseItem, enqueueEbayUpdate });

  async function product(sku: string, sourceChannel: string, listed: Array<[string, string]>): Promise<string> {
    const [p] = await db
      .insert(productMaster)
      .values({
        tenantId,
        sku,
        sourceChannel,
        title: "Bangle",
        descriptionJa: "説明",
        priceJpy: 9800,
        images: P,
        contentHash: appProductContentHash({ title: "Bangle", descriptionJa: "説明", priceJpy: 9800, images: P }),
      })
      .returning({ id: productMaster.id });
    for (const [channel, status] of listed) {
      await db.insert(channelListings).values({ tenantId, productId: p!.id, channel, status, externalId: status === "published" ? `x-${channel}` : null });
    }
    return p!.id;
  }
  const images = async (id: string) => (await db.select({ images: productMaster.images }).from(productMaster).where(eq(productMaster.id, id)))[0]!.images;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["product_change_targets", "product_changes", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    baseItem.mockReset();
    enqueueEbayUpdate.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["product_change_targets", "product_changes", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("saves the new order of an eBay-only product and sends it to eBay, recorded on the edit", async () => {
    const id = await product("app-1", "ebay", [["ebay", "published"]]);
    const r = await editProductPhotos(deps(), id, { seen: P, images: [P[2]!, P[0]!] });
    expect(r.ebay.status).toBe("queued");
    expect(await images(id)).toEqual([P[2], P[0]]);
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(id, r.changeId);
    const [change] = await listProductChanges(db, tenantId, id);
    expect(change).toMatchObject({ id: r.changeId, fields: { images: { before: P, after: [P[2], P[0]] } } });
    expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([["ebay", "pending"]]);
    expect(baseItem).not.toHaveBeenCalled();
  });

  it("only saves it when the product is not on eBay yet (the next listing uses it)", async () => {
    const id = await product("app-2", "ebay", [["ebay", "pending_approval"]]);
    const r = await editProductPhotos(deps(), id, { seen: P, images: [P[1]!] });
    expect(r.ebay.status).toBe("not_listed");
    expect(await images(id)).toEqual([P[1]]);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();
  });

  it("changes nothing for a product also on BASE, or one of BASE's own, and says why", async () => {
    const both = await product("app-3", "ebay", [["base", "published"], ["ebay", "published"]]);
    await expect(editProductPhotos(deps(), both, { seen: P, images: [P[1]!] })).rejects.toThrow(APP_PHOTOS_ON_BASE_MESSAGE);
    const fromBase = await product("base-155939715", "base", [["ebay", "published"]]);
    await expect(editProductPhotos(deps(), fromBase, { seen: P, images: [P[1]!] })).rejects.toThrow(PHOTOS_ON_BASE_MESSAGE);
    expect(await images(both)).toEqual(P);
    expect(await images(fromBase)).toEqual(P);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();
    expect(baseItem).not.toHaveBeenCalled();
  });

  it("refuses a stale view, an unchanged order, and leaving no photo", async () => {
    const id = await product("app-4", "ebay", [["ebay", "published"]]);
    await expect(editProductPhotos(deps(), id, { seen: [P[0]!, P[1]!], images: [P[1]!] })).rejects.toMatchObject({ code: "photos_changed" });
    await expect(editProductPhotos(deps(), id, { seen: P, images: P })).rejects.toThrow("変わっていません");
    await expect(editProductPhotos(deps(), id, { seen: P, images: [] })).rejects.toThrow("1枚以上");
    expect(await images(id)).toEqual(P);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();
  });
});
