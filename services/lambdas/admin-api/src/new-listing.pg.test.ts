import { type ExternalProduct } from "@ai-ec/core";
import { createDbClient, getNewListing, recordNewListingProgress, saveListingTemplate, updateNewListing, writeTaxonomyCache, type Database } from "@ai-ec/db";
import type { EbayReadiness, PhotoStorage } from "@ai-ec/lambda-shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  answerEbayQuestions,
  baseFailureMessage,
  checkListingForEbay,
  type BaseShop,
  discardListing,
  type EbayPhotoUploader,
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
const TEST_CATEGORY = "new-listing-api-test-900";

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
    expect(() => validateNewListingPatch({ target: "amazon" }, T, L)).toThrow(/出品先/);
    expect(validateNewListingPatch({ target: "ebay" }, T, L)).toEqual({ target: "ebay" });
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
  async showItem(itemId: string, stock?: number): Promise<void> {
    if (this.failNextShow) {
      const err = this.failNextShow;
      this.failNextShow = null;
      throw err;
    }
    this.calls.push(stock === undefined ? "show" : `show(stock ${stock})`);
    const item = this.items.get(itemId)!;
    item.visible = 1;
    if (stock !== undefined) item.stock = stock;
  }
  /** Refuse the next show (as BASE answering 500 would). */
  failNextShow: Error | null = null;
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

/** eBay's picture servers: each photo uploaded gets its own URL. `failOn` refuses the n-th upload once. */
class FakeEbay implements EbayPhotoUploader {
  uploads: string[] = [];
  failOn: number | null = null;
  async uploadImage(image: Uint8Array, mimeType: string, fileName: string) {
    if (this.failOn === this.uploads.length + 1) {
      this.failOn = null;
      throw new Error('eBay API error 503: {"errors":[]}');
    }
    expect(mimeType).toBe("image/jpeg");
    this.uploads.push(new TextDecoder().decode(image));
    return `https://i.ebayimg.test/${this.uploads.length}-${fileName}`;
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
  async download(path: string) {
    return this.stored.has(path) ? new TextEncoder().encode(`jpeg:${path}`) : null;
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
  let ebay: FakeEbay;
  let ebayConnected: boolean;
  let budget: number;

  const deps = (overrides: Partial<NewListingDeps> = {}): NewListingDeps => ({
    db,
    tenantId,
    storage,
    withBase: async (fn) => fn(base),
    withEbay: async (fn) => {
      if (!ebayConnected) throw new NewListingError("ebay_not_connected", "eBay が接続されていません。");
      return fn(ebay);
    },
    ebayConnected: async () => ebayConnected,
    canCall: (n) => budget >= n && ((budget -= 1), true),
    ...overrides,
  });

  /** A listing ready to publish, with `n` uploaded photos. */
  async function readyListing(target: "base" | "both" | "ebay", n = 3): Promise<string> {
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
    ebay = new FakeEbay();
    ebayConnected = true;
    budget = Infinity;
    const scoped = sql`tenant_id IN (${tenantId}, ${otherTenantId})`;
    await db.execute(sql`DELETE FROM usage_counters WHERE ${scoped}`);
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
    await db.execute(sql`DELETE FROM usage_counters WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM new_listings WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM listing_templates WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const table of ["sync_jobs", "channel_listings", "inventory_master", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE ${scoped}`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.execute(sql`DELETE FROM ebay_taxonomy_cache WHERE key = ${"aspectspec:v1:" + TEST_CATEGORY}`);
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

  it("lists to BASE and eBay, each directly: one product here, photos to each site, BASE item shown with the stock, eBay draft queued", async () => {
    const id = await readyListing("both");
    const result = await publishNewListing(deps(), id);
    expect(result).toMatchObject({ status: "published", ebay: "drafting" });
    const productId = (result as { productId: string }).productId;

    // BASE: hidden item, photos in order, then shown with the stock under the stock lock.
    expect(base.calls).toEqual(["add", "image1", "image2", "image3", "show(stock 1)"]);
    const [itemId, item] = [...base.items.entries()][0]!;
    expect(item).toMatchObject({ title: "PS4 ストリートファイター6", price: 3500, stock: 1, visible: 1, identifier: expect.stringMatching(/^NL[0-9A-F]{16}$/) });
    expect(item.detail).toBe("動作確認済みです。\n\n【商品の状態】目立った傷や汚れなし");
    // eBay: the same photos, straight from storage (not through BASE).
    expect(ebay.uploads).toHaveLength(3);

    // One product, whose home is this service; each site is a listing of it.
    const [p] = await db.execute<{ sku: string; cost_jpy: number; source_channel: string; images: string[] }>(
      sql`SELECT sku, cost_jpy, source_channel, images FROM product_master WHERE id = ${productId}`,
    );
    expect(p).toMatchObject({ sku: expect.stringMatching(/^app-NL/), cost_jpy: 1200, source_channel: "ebay" });
    expect(p!.images).toEqual(["https://i.ebayimg.test/1-1.jpg", "https://i.ebayimg.test/2-2.jpg", "https://i.ebayimg.test/3-3.jpg"]);
    const listings = await db.execute<{ channel: string; status: string; external_id: string | null }>(
      sql`SELECT channel, status, external_id FROM channel_listings WHERE product_id = ${productId} ORDER BY channel`,
    );
    expect(listings).toEqual([{ channel: "base", status: "published", external_id: itemId }]);
    expect(await count("product_master")).toBe(1);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);

    const row = await getNewListing(db, tenantId, id);
    expect(row).toMatchObject({ status: "published", productId, baseItemId: itemId, imagesAdded: 3, photos: [] });
    expect(storage.stored.size).toBe(0);

    // Publishing again does nothing.
    base.calls = [];
    expect(await publishNewListing(deps(), id)).toEqual({ status: "published", productId, ebay: "drafting" });
    expect(base.calls).toEqual([]);
    expect(ebay.uploads).toHaveLength(3);
  });

  it("BASE と eBay: a BASE failure does not stop eBay; publishing again redoes BASE only, never a second item or photo", async () => {
    const id = await readyListing("both", 2);
    base.failNextShow = new Error('BASE API error 503: {"error":"busy"}');
    const first = await publishNewListing(deps(), id);
    expect(first).toMatchObject({ status: "partial", base: { state: "failed", message: expect.stringContaining("一時的") }, ebay: { state: "done" } });
    const productId = (first as { productId: string }).productId;
    expect(ebay.uploads).toHaveLength(2);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);
    const [failedRow] = await db.execute<{ status: string; last_error: string }>(sql`SELECT status, last_error FROM channel_listings WHERE product_id = ${productId} AND channel = 'base'`);
    expect(failedRow).toMatchObject({ status: "failed", last_error: expect.stringContaining("一時的") });
    expect(await getNewListing(db, tenantId, id)).toMatchObject({ status: "failed", lastError: expect.stringMatching(/^BASE: /) });
    // The photos stay for the site that still needs them.
    expect(storage.stored.size).toBe(2);
    await expect(discardListing({ db, tenantId, storage }, id)).rejects.toMatchObject({ code: "not_editable" });

    base.calls = [];
    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published", productId });
    expect(base.calls).toEqual(["show(stock 1)"]);
    expect(base.items.size).toBe(1);
    expect(ebay.uploads).toHaveLength(2);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);
    expect(storage.stored.size).toBe(0);
  });

  it("BASE と eBay: an eBay failure does not stop BASE; BASE's lost answer never makes a second item", async () => {
    const id = await readyListing("both", 2);
    ebay.failOn = 2;
    base.loseNextAddAnswer = true;
    const first = await publishNewListing(deps(), id);
    expect(first).toMatchObject({ status: "partial", base: { state: "failed" }, ebay: { state: "failed", message: expect.stringContaining("一時的") } });

    const second = await publishNewListing(deps(), id);
    expect(second).toMatchObject({ status: "published" });
    expect(base.items.size).toBe(1);
    expect(base.calls.filter((c) => c === "add")).toHaveLength(1);
    expect(base.calls).toContain("find");
    expect(ebay.uploads).toHaveLength(2);
  });

  it("BASE と eBay: an eBay sale before the BASE item is shown is in the stock BASE shows, and not taken off BASE twice", async () => {
    const id = await readyListing("both", 1);
    await updateNewListing(db, tenantId, id, { stock: 3 });
    budget = 4; // eBay: 1 photo; BASE: links, item, 1 photo; then out before showing
    const first = await publishNewListing(deps(), id);
    expect(first).toMatchObject({ status: "continuing" });
    const productId = (await getNewListing(db, tenantId, id))!.productId!;
    // Sold on eBay meanwhile (the eBay listing is the product's, BASE is not live yet).
    await db.execute(sql`UPDATE inventory_master SET quantity = 2, ebay_sold_since_base_sync = 1 WHERE product_id = ${productId}`);

    budget = Infinity;
    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published" });
    expect(base.calls.at(-1)).toBe("show(stock 2)");
    const [inv] = await db.execute<{ quantity: number; ebay_sold_since_base_sync: number }>(
      sql`SELECT quantity, ebay_sold_since_base_sync FROM inventory_master WHERE product_id = ${productId}`,
    );
    expect(inv).toEqual({ quantity: 2, ebay_sold_since_base_sync: 0 });
  });

  it("finishes a 「BASE と eBay」 listing started before direct sending the way it began (BASE item first)", async () => {
    const id = await readyListing("both", 1);
    const existing = await base.addItem({ title: "PS4 ストリートファイター6", detail: "d", price: 3500, stock: 1, identifier: "x", visible: 0 });
    await recordNewListingProgress(db, tenantId, id, { baseItemId: existing });
    await db.execute(sql`UPDATE new_listings SET status = 'failed' WHERE id = ${id}`);
    const r = await publishNewListing(deps(), id);
    expect(r).toMatchObject({ status: "published", ebay: "drafting" });
    const [p] = await db.execute<{ sku: string }>(sql`SELECT sku FROM product_master WHERE id = ${(r as { productId: string }).productId}`);
    expect(p!.sku).toBe(`base-${existing}`);
    expect(ebay.uploads).toEqual([]);
  });

  it("eBay gets only a listing its rules can finish: asked first, answers kept, and the product starts with them", async () => {
    // Stands in for the eBay draft step's rules: this category needs a closure type.
    const checked: string[] = [];
    const ebayReadiness = async (row: { id: string; ebayAspects: Record<string, string> }): Promise<EbayReadiness> => {
      checked.push(row.id);
      return row.ebayAspects.Closure
        ? { ok: true, fixes: [], words: [], aspects: [], categoryId: null }
        : { ok: false, fixes: [], words: [], aspects: [{ name: "Closure", selectionOnly: true, values: ["Hook", "Magnetic"] }], categoryId: TEST_CATEGORY };
    };
    await writeTaxonomyCache(db, `aspectspec:v1:${TEST_CATEGORY}`, [{ name: "Closure", required: true, selectionOnly: true, multi: false, values: ["Hook", "Magnetic"] }]);

    const id = await readyListing("both");
    await expect(publishNewListing(deps({ ebayReadiness }), id)).rejects.toMatchObject({ code: "ebay_info_needed" });
    // Nothing went anywhere: no BASE item, no product, still a draft to finish.
    expect(base.calls).toEqual([]);
    expect(await count("product_master")).toBe(0);
    expect(await getNewListing(db, tenantId, id)).toMatchObject({ status: "draft" });
    expect(await checkListingForEbay(deps({ ebayReadiness }), id)).toMatchObject({ ok: false, aspects: [{ name: "Closure" }] });

    // Only eBay's own values; the answer is kept in eBay's spelling.
    await expect(answerEbayQuestions(deps({ ebayReadiness }), id, { aspects: { Closure: "Zip" } })).rejects.toMatchObject({ code: "invalid" });
    expect(await answerEbayQuestions(deps({ ebayReadiness }), id, { aspects: { closure: "hook" } })).toMatchObject({ ok: true });
    expect(await getNewListing(db, tenantId, id)).toMatchObject({ ebayAspects: { Closure: "Hook" } });

    const result = await publishNewListing(deps({ ebayReadiness }), id);
    expect(result).toMatchObject({ status: "published", ebay: "drafting" });
    const [p] = await db.execute<{ merchant_aspects: Record<string, string> }>(
      sql`SELECT merchant_aspects FROM product_master WHERE id = ${(result as { productId: string }).productId}`,
    );
    expect(p!.merchant_aspects).toEqual({ Closure: "Hook" });

    // A BASE-only listing is not held to eBay's needs.
    checked.length = 0;
    const baseOnly = await readyListing("base");
    expect(await publishNewListing(deps({ ebayReadiness }), baseOnly)).toMatchObject({ status: "published" });
    expect(checked).toEqual([]);
  });

  it("lists to eBay alone: nothing goes to BASE, photos go to eBay in order, product's home is eBay, eBay draft queued", async () => {
    const id = await readyListing("ebay");
    const result = await publishNewListing(deps(), id);
    expect(result).toMatchObject({ status: "published", ebay: "drafting" });
    expect(base.calls).toEqual([]);
    expect(ebay.uploads.every((u, i) => u.startsWith("jpeg:") && u.endsWith(".jpg") && i < 3)).toBe(true);
    expect(ebay.uploads).toHaveLength(3);

    const productId = (result as { productId: string }).productId;
    const [p] = await db.execute<{ sku: string; source_channel: string; images: string[]; description_ja: string; status: string; cost_jpy: number }>(
      sql`SELECT sku, source_channel, images, description_ja, status, cost_jpy FROM product_master WHERE id = ${productId}`,
    );
    expect(p).toMatchObject({ source_channel: "ebay", status: "draft", cost_jpy: 1200 });
    expect(p!.sku).toMatch(/^app-NL[0-9A-F]{16}$/);
    expect(p!.images).toEqual(["https://i.ebayimg.test/1-1.jpg", "https://i.ebayimg.test/2-2.jpg", "https://i.ebayimg.test/3-3.jpg"]);
    // The condition the seller chose, in the words the eBay rules read.
    expect(p!.description_ja).toBe("動作確認済みです。\n\n【商品の状態】目立った傷や汚れなし");
    const [inv] = await db.execute<{ quantity: number }>(sql`SELECT quantity FROM inventory_master WHERE product_id = ${productId}`);
    expect(inv!.quantity).toBe(1);
    expect(await count("channel_listings", sql`product_id = ${productId} AND channel = 'base'`)).toBe(0);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);
    expect(storage.stored.size).toBe(0);

    // Publishing again does nothing more.
    expect(await publishNewListing(deps(), id)).toEqual({ status: "published", productId, ebay: "drafting" });
    expect(ebay.uploads).toHaveLength(3);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);
  });

  it("eBay alone: carries on after a stop or an eBay failure without a second product, photo or draft job", async () => {
    const id = await readyListing("ebay", 4);
    // Room for the product and one photo only (each photo needs 2 calls).
    budget = 2;
    expect(await publishNewListing(deps(), id)).toEqual({ status: "continuing", imagesAdded: 1, photoCount: 4 });
    const mid = (await getNewListing(db, tenantId, id))!;
    expect(mid).toMatchObject({ status: "draft", imagesAdded: 1 });
    expect(mid.productId).not.toBeNull();
    expect(newListingView(mid).editable).toBe(false);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(0);

    // eBay fails on the 3rd photo: the listing fails and keeps the two eBay already has.
    budget = Infinity;
    ebay.failOn = 3;
    await expect(publishNewListing(deps(), id)).rejects.toMatchObject({ code: "ebay_failed", message: expect.stringContaining("eBay が一時的に応答しませんでした") });
    expect((await getNewListing(db, tenantId, id))!).toMatchObject({ status: "failed", imagesAdded: 2 });

    // Publishing again finishes it: one product, four photos, one draft job.
    const done = await publishNewListing(deps(), id);
    expect(done).toMatchObject({ status: "published" });
    expect(await count("product_master")).toBe(1);
    const [p] = await db.execute<{ images: string[] }>(sql`SELECT images FROM product_master WHERE id = ${mid.productId}`);
    expect(p!.images).toHaveLength(4);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);
    // A started eBay listing cannot be thrown away (its product exists).
    await expect(discardListing({ db, tenantId, storage }, id)).rejects.toMatchObject({ code: "not_editable" });
  });

  it("eBay alone: waits without failing when eBay is not connected, and BASE's daily limit does not apply", async () => {
    const id = await readyListing("ebay", 1);
    ebayConnected = false;
    await expect(publishNewListing(deps(), id)).rejects.toMatchObject({ code: "ebay_not_connected" });
    const waiting = (await getNewListing(db, tenantId, id))!;
    expect(waiting.status).toBe("draft");
    ebayConnected = true;
    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published" });
    expect(base.calls).toEqual([]);
  });

  it("eBay alone: emoji are allowed (BASE's rule), and another shop's eBay listing is out of reach", async () => {
    const id = await readyListing("ebay", 1);
    await updateNewListing(db, tenantId, id, { titleJa: "限定 ✨ フィギュア" });
    expect((await getNewListing(db, tenantId, id))!.titleJa).toContain("✨");
    await expect(publishNewListing(deps({ tenantId: otherTenantId }), id)).rejects.toMatchObject({ code: "not_found" });
    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published" });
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

  it("BASE と eBay by a BASE-only seller: BASE goes out now, eBay waits for its connection, then only eBay is sent", async () => {
    ebayConnected = false;
    const id = await readyListing("both", 1);
    const first = await publishNewListing(deps(), id);
    expect(first).toMatchObject({ status: "partial", base: { state: "done" }, ebay: { state: "waiting", message: expect.stringContaining("接続") } });
    expect(base.calls).toEqual(["add", "image1", "show(stock 1)"]);
    expect(ebay.uploads).toEqual([]);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId}`)).toBe(0);
    expect(await getNewListing(db, tenantId, id)).toMatchObject({ status: "failed", lastError: expect.stringMatching(/^eBay: /) });

    ebayConnected = true;
    base.calls = [];
    expect(await publishNewListing(deps(), id)).toMatchObject({ status: "published", ebay: "drafting" });
    expect(base.calls).toEqual([]);
    expect(ebay.uploads).toHaveLength(1);
    expect(await count("jobs", sql`payload->>'tenantId' = ${tenantId} AND type = 'ai_generate'`)).toBe(1);
  });

  it("carries on where it stopped when the request's allowance of calls runs out", async () => {
    const id = await readyListing("base", 4);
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
    const id = await readyListing("base", 1);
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
