import { type ExternalProduct } from "@ai-ec/core";
import { createDbClient, getNewListing, recordNewListingProgress, saveListingTemplate, updateNewListing, type Database } from "@ai-ec/db";
import type { PhotoStorage } from "@ai-ec/lambda-shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  baseFailureMessage,
  type BaseShop,
  discardListing,
  type NewListingDeps,
  NewListingError,
  newListingPhotoSlots,
  newListingView,
  photoDraftInput,
  publishNewListing,
  startNewListing,
  validateNewListingPatch,
} from "./new-listing.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "new-listing-api-test";
const T = "11111111-1111-1111-1111-111111111111";
const L = "22222222-2222-2222-2222-222222222222";

describe("validateNewListingPatch", () => {
  it("accepts the seller's entries and only this listing's photos", () => {
    const photo = `${T}/${L}/abc-1.jpg`;
    expect(validateNewListingPatch({ target: "base", titleJa: " 名前 ", priceJpy: 3500, stock: 2, costJpy: null, conditionKey: "no_marks", photos: [photo] }, T, L)).toEqual({
      target: "base",
      titleJa: "名前",
      priceJpy: 3500,
      stock: 2,
      costJpy: null,
      conditionKey: "no_marks",
      photos: [photo],
    });
  });

  it("refuses another listing's or another shop's photo, unknown choices and bad numbers, in Japanese", () => {
    expect(() => validateNewListingPatch({ photos: [`99999999-9999-9999-9999-999999999999/${L}/a.jpg`] }, T, L)).toThrow(/この出品の写真ではない/);
    expect(() => validateNewListingPatch({ photos: [`${T}/${L}/../x.jpg`] }, T, L)).toThrow(/この出品の写真ではない/);
    expect(() => validateNewListingPatch({ photos: [`${T}/${L}/a.jpg`, `${T}/${L}/a.jpg`] }, T, L)).toThrow(/2回/);
    expect(() => validateNewListingPatch({ target: "ebay" }, T, L)).toThrow(/出品先/);
    expect(() => validateNewListingPatch({ conditionKey: "mint" }, T, L)).toThrow(/状態/);
    expect(() => validateNewListingPatch({ priceJpy: 0 }, T, L)).toThrow(/1以上の整数/);
    expect(() => validateNewListingPatch({ stock: 1.5 }, T, L)).toThrow(/1以上の整数/);
    expect(() => validateNewListingPatch(null, T, L)).toThrow(NewListingError);
  });
});

describe("baseFailureMessage", () => {
  it("shows BASE's own reason for a refused entry, and plain words otherwise", () => {
    const refused = new Error(`BASE API error 400: ${JSON.stringify({ error: "invalid_request", error_description: "商品名は200文字以内で入力してください。" })}`);
    expect(baseFailureMessage(refused)).toBe("BASE が登録を受け付けませんでした: 商品名は200文字以内で入力してください。内容を直してもう一度出品してください。");
    expect(baseFailureMessage(new Error("BASE API error 400: <html>"))).toContain("(400)");
    expect(baseFailureMessage(new Error("BASE API error 503: x"))).toContain("一時的");
    expect(baseFailureMessage(new Error("BASE API error 401: x"))).toContain("接続し直して");
    expect(baseFailureMessage(new Error("network connection lost"))).toContain("続きから");
  });
});

/** BASE as a shop: items created, photos given, whether shown. */
class FakeBase implements BaseShop {
  items = new Map<string, { title: string; detail: string; price: number; stock: number; identifier: string; visible: 0 | 1; images: string[] }>();
  calls: string[] = [];
  nextId = 900_000;
  /** Create the item, then lose the answer (as a dropped connection would). */
  loseNextAddAnswer = false;

  async addItem(fields: { title: string; detail: string; price: number; stock: number; identifier: string; visible: 0 | 1 }): Promise<string> {
    this.calls.push("add");
    const id = String(this.nextId++);
    this.items.set(id, { ...fields, images: [] });
    if (this.loseNextAddAnswer) {
      this.loseNextAddAnswer = false;
      throw new Error("network connection lost");
    }
    return id;
  }
  async addImage(itemId: string, imageNo: number, imageUrl: string): Promise<void> {
    this.calls.push(`image${imageNo}`);
    const item = this.items.get(itemId)!;
    item.images[imageNo - 1] = `https://base-ec2.akamaized.net/images/item/origin/${imageUrl.split("/").pop()}`;
  }
  async showItem(itemId: string): Promise<void> {
    this.calls.push("show");
    this.items.get(itemId)!.visible = 1;
  }
  async findItemIdByIdentifier(identifier: string): Promise<string | null> {
    this.calls.push("find");
    for (const [id, item] of this.items) if (item.identifier === identifier) return id;
    return null;
  }
  async getItem(itemId: string): Promise<ExternalProduct | null> {
    this.calls.push("get");
    const item = this.items.get(itemId);
    if (!item) return null;
    return {
      externalId: itemId,
      title: item.title,
      descriptionHtml: item.detail,
      priceJpy: item.price,
      quantity: item.stock,
      images: item.images,
      updatedAt: new Date(),
      identifier: item.identifier,
    };
  }
}

class FakeStorage implements PhotoStorage {
  stored = new Set<string>();
  removedFolders: string[] = [];
  async createUploadSlots(paths: string[]) {
    return paths.map((path) => ({ path, token: `tok-${path}`, signedUrl: `https://storage.test/upload/${path}` }));
  }
  lastLinkSeconds: number | undefined;
  async signedReadUrls(paths: string[], seconds?: number) {
    this.lastLinkSeconds = seconds;
    return paths.map((p) => (this.stored.has(p) ? `https://storage.test/read/${p}` : null));
  }
  async remove(paths: string[]) {
    for (const p of paths) this.stored.delete(p);
  }
  async removeFolder(prefix: string) {
    this.removedFolders.push(prefix);
    for (const p of [...this.stored]) if (p.startsWith(prefix)) this.stored.delete(p);
  }
}

describe.skipIf(!DATABASE_URL)("new listing from the app (real Postgres, fake BASE and storage)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let base: FakeBase;
  let storage: FakeStorage;
  let budget: number;

  const deps = (overrides: Partial<NewListingDeps> = {}): NewListingDeps => ({
    db,
    tenantId,
    storage,
    withBase: async (fn) => fn(base),
    canCall: (n) => budget >= n && ((budget -= 1), true),
    ...overrides,
  });

  /** A listing ready to publish, with `n` uploaded photos. */
  async function readyListing(target: "base" | "both", n = 3): Promise<string> {
    const l = await startNewListing({ db, tenantId });
    const slots = await newListingPhotoSlots({ db, tenantId, storage }, l.id, n);
    for (const s of slots) storage.stored.add(s.path);
    await updateNewListing(db, tenantId, l.id, {
      target,
      titleJa: "PS4 ストリートファイター6",
      descriptionJa: "動作確認済みです。",
      conditionKey: "no_marks",
      priceJpy: 3500,
      stock: 1,
      costJpy: 1200,
      photos: slots.map((s) => s.path),
    });
    return l.id;
  }

  async function count(table: string, where = sql`tenant_id = ${tenantId}`): Promise<number> {
    const [row] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${where}`);
    return row!.n;
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'free', 'active') RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    base = new FakeBase();
    storage = new FakeStorage();
    budget = Infinity;
    const scoped = sql`tenant_id IN (${tenantId}, ${otherTenantId})`;
    await db.execute(sql`DELETE FROM new_listings WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM listing_templates WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId})`);
    for (const table of ["sync_jobs", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped}`);
    }
    await db.execute(sql`UPDATE tenants SET plan = 'free', status = 'active' WHERE id = ${tenantId}`);
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM new_listings WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM listing_templates WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const table of ["sync_jobs", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped}`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("drafts from photos with short links to the first six saved photos of this shop's own listing only", async () => {
    const id = await readyListing("base", 8);
    const input = await photoDraftInput({ db, tenantId, storage }, id, "  CAPCOM のソフト ");
    expect(input.photoUrls).toHaveLength(6);
    expect(input.photoUrls!.every((u) => u.startsWith(`https://storage.test/read/${tenantId}/${id}/`))).toBe(true);
    expect(input).toMatchObject({ photoUrlHosts: ["storage.test"], sellerNotes: "CAPCOM のソフト" });
    expect(storage.lastLinkSeconds).toBe(600);

    // Another shop cannot draft this listing, and a listing already on BASE is not drafted.
    await expect(photoDraftInput({ db, tenantId: otherTenantId, storage }, id, null)).rejects.toMatchObject({ code: "not_found" });
    await publishNewListing(deps(), id);
    await expect(photoDraftInput({ db, tenantId, storage }, id, null)).rejects.toMatchObject({ code: "not_editable" });

    // Photos whose upload never finished give no link: nothing would be sent.
    const empty = await startNewListing({ db, tenantId });
    const [slot] = await newListingPhotoSlots({ db, tenantId, storage }, empty.id, 1);
    await updateNewListing(db, tenantId, empty.id, { photos: [slot!.path] });
    await expect(photoDraftInput({ db, tenantId, storage }, empty.id, "")).rejects.toMatchObject({ code: "photos_missing" });
  });

  it("lists to BASE and eBay: hidden item, photos in order, shown, product made, eBay draft queued, photos deleted", async () => {
    const id = await readyListing("both");
    const result = await publishNewListing(deps(), id);
    expect(result).toMatchObject({ status: "published", ebay: "drafting" });

    expect(base.calls).toEqual(["add", "image1", "image2", "image3", "show", "get"]);
    const [item] = [...base.items.values()];
    expect(item).toMatchObject({ title: "PS4 ストリートファイター6", price: 3500, stock: 1, visible: 1, identifier: expect.stringMatching(/^NL[0-9A-F]{16}$/) });
    // The seller's chosen condition, as the phrase the eBay rules read.
    expect(item!.detail).toBe("動作確認済みです。\n\n【商品の状態】目立った傷や汚れなし");

    const productId = (result as { productId: string }).productId;
    const [p] = await db.execute<{ sku: string; cost_jpy: number; source_channel: string }>(sql`SELECT sku, cost_jpy, source_channel FROM product_master WHERE id = ${productId}`);
    expect(p).toMatchObject({ sku: `base-${[...base.items.keys()][0]}`, cost_jpy: 1200, source_channel: "base" });
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);

    const row = await getNewListing(db, tenantId, id);
    expect(row).toMatchObject({ status: "published", productId, imagesAdded: 3, photos: [] });
    expect(storage.stored.size).toBe(0);

    // Publishing again does nothing.
    base.calls = [];
    expect(await publishNewListing(deps(), id)).toEqual({ status: "published", productId, ebay: "drafting" });
    expect(base.calls).toEqual([]);
  });

  it("adds the shop's BASE template after the condition, unless the seller turned it off", async () => {
    await saveListingTemplate(db, tenantId, "base", "", "発送は3営業日以内です。");
    const id = await readyListing("base", 1);
    await publishNewListing(deps(), id);
    expect([...base.items.values()][0]!.detail).toBe("動作確認済みです。\n\n【商品の状態】目立った傷や汚れなし\n\n発送は3営業日以内です。");

    base = new FakeBase();
    base.nextId = 950_000;
    const off = await readyListing("base", 1);
    await updateNewListing(db, tenantId, off, { useTemplate: false });
    await publishNewListing(deps(), off);
    expect([...base.items.values()][0]!.detail).toBe("動作確認済みです。\n\n【商品の状態】目立った傷や汚れなし");
  });

  it("lists to BASE only: no eBay draft", async () => {
    const id = await readyListing("base", 1);
    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published", ebay: "not_requested" });
    expect(await count("product_master")).toBe(1);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId}`)).toBe(0);
    expect(await count("sync_jobs")).toBe(0);
  });

  it("carries on where it stopped when the request's allowance of calls runs out", async () => {
    const id = await readyListing("both", 4);
    budget = 4; // signed links, item, two photos
    expect(await publishNewListing(deps(), id)).toEqual({ status: "continuing", imagesAdded: 2, photoCount: 4 });
    expect(await getNewListing(db, tenantId, id)).toMatchObject({ status: "draft", imagesAdded: 2 });
    expect(base.calls).toEqual(["add", "image1", "image2"]);

    budget = Infinity;
    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published" });
    // Never a second item; the remaining photos go on as 3 and 4.
    expect(base.calls).toEqual(["add", "image1", "image2", "image3", "image4", "show", "get"]);
    expect(base.items.size).toBe(1);
  });

  it("never creates the item twice when BASE's answer was lost", async () => {
    const id = await readyListing("both", 1);
    base.loseNextAddAnswer = true;
    await expect(publishNewListing(deps(), id)).rejects.toMatchObject({ code: "base_failed" });
    expect(await getNewListing(db, tenantId, id)).toMatchObject({ status: "failed", baseItemId: null });

    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published" });
    expect(base.items.size).toBe(1);
    expect(base.calls.filter((c) => c === "add")).toHaveLength(1);
    expect(base.calls).toContain("find");
  });

  it("checks everything before BASE is touched: entries, photos, plan limit", async () => {
    const empty = await startNewListing({ db, tenantId });
    const err = await publishNewListing(deps(), empty.id).catch((e: NewListingError) => e);
    expect(err).toMatchObject({ code: "invalid" });
    expect((err as NewListingError).problems.map((p) => p.field)).toEqual(["titleJa", "conditionKey", "priceJpy", "photos"]);

    const noUpload = await readyListing("base", 2);
    storage.stored.clear();
    await expect(publishNewListing(deps(), noUpload)).rejects.toMatchObject({ code: "photos_missing" });
    expect(await getNewListing(db, tenantId, noUpload)).toMatchObject({ status: "draft", baseItemId: null });

    // The free plan's 20 products: 19 imported, one listing already on its way to BASE.
    for (let i = 0; i < 19; i++) {
      await db.execute(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, status, content_hash) VALUES (${tenantId}, ${`base-x${i}`}, 'base', 't', 1000, 'draft', 'h')`);
    }
    const onItsWay = await readyListing("base", 1);
    await recordNewListingProgress(db, tenantId, onItsWay, { baseItemId: "800001" });
    const full = await readyListing("base", 1);
    await expect(publishNewListing(deps(), full)).rejects.toMatchObject({ code: "product_limit" });
    expect(base.calls).toEqual([]);
  });

  it("refuses a shop that may not add products, and keeps each shop to its own listings", async () => {
    const id = await readyListing("both", 1);
    await db.execute(sql`UPDATE tenants SET status = 'past_due' WHERE id = ${tenantId}`);
    await expect(publishNewListing(deps(), id)).rejects.toMatchObject({ code: "not_allowed" });

    await expect(publishNewListing(deps({ tenantId: otherTenantId }), id)).rejects.toMatchObject({ code: "not_found" });
    await expect(discardListing({ db, tenantId: otherTenantId, storage }, id)).rejects.toMatchObject({ code: "not_found" });
    expect(base.calls).toEqual([]);
  });

  it("discards an unsent listing with its photos, but not one already on BASE", async () => {
    const id = await readyListing("both", 2);
    await discardListing({ db, tenantId, storage }, id);
    expect(storage.removedFolders).toEqual([`${tenantId}/${id}/`]);
    expect(await getNewListing(db, tenantId, id)).toBeNull();

    const sent = await readyListing("both", 1);
    await recordNewListingProgress(db, tenantId, sent, { baseItemId: "800002" });
    await expect(discardListing({ db, tenantId, storage }, sent)).rejects.toMatchObject({ code: "not_editable" });
    await expect(newListingPhotoSlots({ db, tenantId, storage }, sent, 1)).rejects.toMatchObject({ code: "not_editable" });
    expect(newListingView((await getNewListing(db, tenantId, sent))!)).toMatchObject({ editable: false, onBase: true });
  });

  it("gives at most 20 photo slots, under the listing's own folder", async () => {
    const l = await startNewListing({ db, tenantId });
    const slots = await newListingPhotoSlots({ db, tenantId, storage }, l.id, 20);
    expect(slots).toHaveLength(20);
    expect(slots.every((s) => s.path.startsWith(`${tenantId}/${l.id}/`) && s.path.endsWith(".jpg"))).toBe(true);
    await expect(newListingPhotoSlots({ db, tenantId, storage }, l.id, 21)).rejects.toMatchObject({ code: "invalid" });
  });
});
