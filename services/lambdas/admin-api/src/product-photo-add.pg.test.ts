import { appProductContentHash, baseItemContentHash, channelListings, createDbClient, listProductChanges, newListings, productMaster, startBasePhotoReorder, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseItemPhotos } from "./base-photo-reorder.js";
import { addProductPhoto, ebayPhotoFailure, productPhotoSlots, type PhotoAddDeps } from "./product-photo-add.js";

const P = ["https://i.ebayimg.com/a.jpg", "https://i.ebayimg.com/b.jpg"];
const B = [1, 2, 3].map((n) => `https://base-ec2.akamaized.net/images/item/origin/b${n}.jpg`);
const ITEM = { externalId: "100000003", title: "ブレスレット", descriptionHtml: "d", priceJpy: 56000, quantity: 1, updatedAt: new Date("2026-12-27T00:00:00Z") };

/** A JPEG header saying the photo is `w`×`h`. */
const jpeg = (w: number, h: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);

class FakeBase {
  slots: Array<string | null> = Array(20).fill(null);
  item = { ...ITEM };
  adds: number[] = [];
  /** "lost": BASE takes the photo, its answer never comes. "refused": BASE does not take it. */
  next: "ok" | "lost" | "refused" | "silent" = "ok";
  constructor(photos: string[]) {
    photos.forEach((p, i) => (this.slots[i] = p));
  }
  answer = (): BaseItemPhotos => ({ item: { ...this.item, images: this.slots.filter(Boolean) as string[] }, slots: [...this.slots] });
  access = {
    read: async () => this.answer(),
    deleteImage: async () => {
      throw new Error("never deletes");
    },
    addImage: async (_: string, no: number) => {
      if (this.slots[no - 1]) throw new Error("added into a taken number");
      const how = this.next;
      this.next = "ok";
      if (how === "refused") throw new Error("画像を取得できませんでした");
      if (how === "silent") return this.answer();
      this.adds.push(no);
      this.slots[no - 1] = `https://base-ec2.akamaized.net/images/item/origin/new${no}.jpg`;
      if (how === "lost") throw new Error("network: answer lost");
      return this.answer();
    },
  };
}

it("tells the seller why eBay did not take a photo, without internals", () => {
  expect(ebayPhotoFailure(new Error("eBay API error 401: token"))).toContain("接続し直して");
  expect(ebayPhotoFailure(new Error("eBay API error 400: x"))).toContain("別の写真");
  expect(ebayPhotoFailure(new Error("socket hang up"))).not.toContain("socket");
});

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-photo-add-test";

describe.skipIf(!DATABASE_URL)("adding a photo to a product (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenantId: string;
  let base: FakeBase;
  let files: Map<string, Uint8Array>;
  const enqueueEbayUpdate = vi.fn<(productId: string, changeId: string | null) => Promise<void>>();
  const uploadToEbay = vi.fn<(bytes: Uint8Array) => Promise<string | null>>();
  const deps = (): PhotoAddDeps => ({
    db,
    tenantId,
    actor: "owner@example.com",
    baseItem: async () => null,
    enqueueEbayUpdate,
    basePhotos: async () => base.access,
    uploadToEbay,
    storage: {
      createUploadSlots: async (paths) => paths.map((path) => ({ path, token: "t", signedUrl: "https://storage.example/u" })),
      signedReadUrls: async (paths) => paths.map((p) => (files.has(p) ? `https://storage.example/${p}` : null)),
      download: async (path) => files.get(path) ?? null,
      remove: async (paths) => paths.forEach((p) => files.delete(p)),
      removeFolder: async (prefix) => [...files.keys()].filter((k) => k.startsWith(prefix)).forEach((k) => files.delete(k)),
    },
  });

  async function product(sku: string, images: string[], listed: Array<[string, string, string?]>): Promise<string> {
    const home = sku.startsWith("base-") ? "base" : "ebay";
    const contentHash =
      home === "base"
        ? baseItemContentHash({ title: ITEM.title, descriptionHtml: "d", priceJpy: 56000, images })
        : appProductContentHash({ title: ITEM.title, descriptionJa: "d", priceJpy: 56000, images });
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku, sourceChannel: home, title: ITEM.title, descriptionJa: "d", priceJpy: 56000, images, contentHash })
      .returning({ id: productMaster.id });
    for (const [channel, status, externalId] of listed) {
      await db.insert(channelListings).values({ tenantId, productId: p!.id, channel, status, externalId: externalId ?? null });
    }
    return p!.id;
  }
  const row = async (id: string) => (await db.select().from(productMaster).where(eq(productMaster.id, id)))[0]!;
  function uploaded(id: string, bytes = jpeg(1600, 1200)): string {
    const path = `${tenantId}/${id}/${crypto.randomUUID()}.jpg`;
    files.set(path, bytes);
    return path;
  }
  /** Nothing went out and nothing was recorded. */
  async function untouched(id: string, images: string[]) {
    expect((await row(id)).images).toEqual(images);
    expect(base.adds).toEqual([]);
    expect(await listProductChanges(db, tenantId, id)).toEqual([]);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();
  }

  const TABLES = ["usage_counters", "new_listings", "base_photo_reorders", "product_change_targets", "product_changes", "channel_listings", "product_master"];
  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    for (const t of TABLES) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id = ${tenantId}`);
    enqueueEbayUpdate.mockReset().mockResolvedValue(undefined);
    uploadToEbay.mockReset().mockResolvedValue("https://i.ebayimg.com/new.jpg");
    files = new Map();
    base = new FakeBase(B);
  });
  afterAll(async () => {
    if (!db) return;
    for (const t of TABLES) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
    await db.$client.end();
  });

  it("a BASE product: goes after BASE's photos, and the next BASE import sees nothing new", async () => {
    const id = await product("base-100000003", B, [["ebay", "published", "1"]]);
    const path = uploaded(id);
    const r = await addProductPhoto(deps(), id, { seen: B, path });
    expect(base.adds).toEqual([4]);
    expect(r).toEqual({ images: [...B, base.slots[3]], ebay: "queued" });
    const p = await row(id);
    expect(p.images).toEqual(r.images);
    expect(p.contentHash).toBe(baseItemContentHash(base.answer().item));
    const [change] = await listProductChanges(db, tenantId, id);
    expect(change).toMatchObject({ fields: { images: { before: B, after: r.images } } });
    expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([["base", "applied"], ["ebay", "pending"]]);
    expect(uploadToEbay).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it("does not add it twice when BASE's answer is lost, and adds nothing when BASE refuses", async () => {
    const id = await product("base-100000003", B, []);
    base.next = "refused";
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id) })).rejects.toMatchObject({ code: "photo_not_added" });
    base.next = "silent";
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id) })).rejects.toMatchObject({ code: "photo_not_added" });
    await untouched(id, B);
    base.next = "lost";
    const r = await addProductPhoto(deps(), id, { seen: B, path: uploaded(id) });
    expect(base.adds).toEqual([4]);
    expect((await row(id)).images).toEqual(r.images);
  });

  it("a photo BASE has and this service could not record is told apart: it must not be sent again", async () => {
    const id = await product("base-100000003", B, []);
    const access = base.access;
    const meanwhile: PhotoAddDeps["basePhotos"] = async () => ({
      ...access,
      read: () => access.read(),
      addImage: async (item, no) => {
        const answer = await access.addImage(item, no);
        await db.update(productMaster).set({ images: B.slice(1) }).where(eq(productMaster.id, id));
        return answer;
      },
    });
    await expect(addProductPhoto({ ...deps(), basePhotos: meanwhile }, id, { seen: B, path: uploaded(id) })).rejects.toMatchObject({ code: "photo_on_base" });
    expect(base.adds).toEqual([4]);
  });

  it("a product of this service's own: eBay's picture servers hold the photo, and BASE gets it too when it is there", async () => {
    const only = await product("app-1", P, [["ebay", "published", "1"]]);
    const r = await addProductPhoto(deps(), only, { seen: P, path: uploaded(only) });
    expect(r).toEqual({ images: [...P, "https://i.ebayimg.com/new.jpg"], ebay: "queued" });
    expect(base.adds).toEqual([]);
    expect((await row(only)).contentHash).toBe(appProductContentHash({ title: ITEM.title, descriptionJa: "d", priceJpy: 56000, images: r.images }));

    base = new FakeBase(B.slice(0, 2));
    const both = await product("app-2", P, [["base", "published", "100000003"]]);
    expect((await addProductPhoto(deps(), both, { seen: P, path: uploaded(both) })).images).toEqual([...P, "https://i.ebayimg.com/new.jpg"]);
    expect(base.adds).toEqual([3]);

    // Photos that are BASE's own stay BASE's own.
    uploadToEbay.mockClear();
    base = new FakeBase(B);
    const fromBase = await product("app-3", B, [["base", "published", "100000003"]]);
    expect((await addProductPhoto(deps(), fromBase, { seen: B, path: uploaded(fromBase) })).images).toEqual([...B, base.slots[3]]);
    expect(uploadToEbay).not.toHaveBeenCalled();
  });

  it("takes the first photo of a product that has none", async () => {
    base = new FakeBase([]);
    const id = await product("base-100000003", [], []);
    expect((await addProductPhoto(deps(), id, { seen: [], path: uploaded(id) })).images).toHaveLength(1);
    expect(base.adds).toEqual([1]);
  });

  it("adds nothing when BASE or this service has other photos than the seller saw", async () => {
    const id = await product("base-100000003", B, []);
    await expect(addProductPhoto(deps(), id, { seen: B.slice(1), path: uploaded(id) })).rejects.toMatchObject({ code: "photos_changed" });
    base.slots[3] = "https://base-ec2.akamaized.net/images/item/origin/other.jpg";
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id) })).rejects.toThrow("BASE 側で商品が先に変更");
    base = new FakeBase(B);
    base.slots[1] = null;
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id) })).rejects.toThrow("空き");
    base = new FakeBase(B);
    base.item.priceJpy = 1;
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id) })).rejects.toThrow("BASE 側で商品が先に変更");
    const app = await product("app-1", P, [["base", "published", "100000003"]]);
    await expect(addProductPhoto(deps(), app, { seen: P, path: uploaded(app) })).rejects.toThrow("枚数が違う");
    await untouched(id, B);
    await untouched(app, P);
  });

  it("waits for a reorder still on its way to BASE, and for the product's own listing to finish", async () => {
    const id = await product("base-100000003", B, []);
    await startBasePhotoReorder(db, { tenantId, productId: id, actor: "a", seen: B, next: [B[1]!, B[0]!, B[2]!], baseItemId: "100000003", baseImages: B });
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id) })).rejects.toThrow("反映しているところ");
    const app = await product("app-1", P, []);
    await db.insert(newListings).values({ tenantId, productId: app, status: "failed" });
    await expect(addProductPhoto(deps(), app, { seen: P, path: uploaded(app) })).rejects.toThrow("出品の途中");
    expect(base.adds).toEqual([]);
    expect(uploadToEbay).not.toHaveBeenCalled();
  });

  it("refuses another shop's photo, a missing or broken file, and one too small for eBay", async () => {
    const id = await product("base-100000003", B, []);
    const other = `${crypto.randomUUID()}/${id}/${crypto.randomUUID()}.jpg`;
    files.set(other, jpeg(1600, 1200));
    for (const path of [other, `${tenantId}/${id}/../x.jpg`, undefined]) {
      await expect(addProductPhoto(deps(), id, { seen: B, path })).rejects.toMatchObject({ code: "invalid_edit" });
    }
    await expect(addProductPhoto(deps(), id, { seen: B, path: `${tenantId}/${id}/a.jpg` })).rejects.toThrow("アップロードが終わっていません");
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id, new TextEncoder().encode("<html>")) })).rejects.toThrow("読み取れません");
    await expect(addProductPhoto(deps(), id, { seen: B, path: uploaded(id, jpeg(499, 300)) })).rejects.toThrow("小さすぎます(499×300)");
    await untouched(id, B);
    await expect(addProductPhoto({ ...deps(), tenantId: crypto.randomUUID() }, id, { seen: B, path: other })).rejects.toMatchObject({ code: "product_not_found" });
  });

  it("an eBay-only product without eBay connected: says so, adds nothing", async () => {
    const id = await product("app-1", P, []);
    uploadToEbay.mockResolvedValue(null);
    await expect(addProductPhoto(deps(), id, { seen: P, path: uploaded(id) })).rejects.toMatchObject({ code: "ebay_not_connected" });
    await untouched(id, P);
  });

  it("gives upload slots up to 20 photos, under the shop and the product, and clears what was left behind", async () => {
    const id = await product("base-100000003", B, []);
    uploaded(id);
    const slots = await productPhotoSlots(deps(), id, 17);
    expect(slots.every((s) => s.path.startsWith(`${tenantId}/${id}/`))).toBe(true);
    expect(files.size).toBe(0);
    for (const n of [0, 18, 1.5, NaN]) await expect(productPhotoSlots(deps(), id, n)).rejects.toMatchObject({ code: "invalid_edit" });
    await expect(productPhotoSlots({ ...deps(), tenantId: crypto.randomUUID() }, id, 1)).rejects.toMatchObject({ code: "product_not_found" });
  });
});
