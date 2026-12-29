import { contentHash, type ExternalProduct } from "@ai-ec/core";
import { aiListingDraft, channelListings, createDbClient, japaneseBasis, listingHolds, listProductChanges, productMaster, recordChangeFromBase, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type BaseItemAccess, editProduct, ProductEditError, restoreProductChange, retryProductChange, validateProductEdit } from "./product-edit.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-edit-test";

describe("validateProductEdit", () => {
  it("accepts a well-formed edit and trims titles", () => {
    expect(validateProductEdit({ titleJa: "  新しい名前 ", priceJpy: 3500, descriptionJa: " 説明 " })).toEqual({
      titleJa: "新しい名前",
      priceJpy: 3500,
      descriptionJa: " 説明 ",
    });
  });

  it("refuses an eBay title over 80 characters, an empty title and a non-integer price, in Japanese", () => {
    expect(() => validateProductEdit({ titleEn: "x".repeat(81) })).toThrow(/80文字以内/);
    expect(() => validateProductEdit({ titleJa: "  " })).toThrow(/入力してください/);
    expect(() => validateProductEdit({ priceJpy: 0 })).toThrow(/1以上の整数/);
    expect(() => validateProductEdit({ priceJpy: 10.5 })).toThrow(/1以上の整数/);
    // The same limit as a new listing: past it BASE was changed first, and then this service could not keep it.
    expect(() => validateProductEdit({ priceJpy: 100_000_000 })).toThrow(/99,999,999/);
    expect(validateProductEdit({ priceJpy: 99_999_999 })).toEqual({ priceJpy: 99_999_999 });
    expect(() => validateProductEdit(null)).toThrow(ProductEditError);
    expect(() => validateProductEdit({ titleJa: "新品 ✨🎮" })).toThrow(/絵文字/);
    expect(() => validateProductEdit({ descriptionJa: "説明😊" })).toThrow(/絵文字/);
    // English goes to eBay, not BASE; ordinary Japanese symbols stay allowed.
    expect(validateProductEdit({ titleJa: "限定★モデル ♪", titleEn: "Limited" })).toEqual({ titleJa: "限定★モデル ♪", titleEn: "Limited" });
  });
});

describe.skipIf(!DATABASE_URL)("editProduct (real Postgres, fake BASE and eBay)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let productId: string;
  const images = ["https://base-ec2.akamaized.net/images/item/origin/a.jpg"];

  // BASE as it is: the item this service last read, unless a test changes it.
  let remote: ExternalProduct;
  const editItem = vi.fn<BaseItemAccess["editItem"]>();
  const enqueueEbayUpdate = vi.fn<(productId: string, changeId: string | null) => Promise<void>>();
  const deps = () => ({
    db,
    tenantId,
    actor: "owner@example.com",
    baseItem: async (): Promise<BaseItemAccess> => ({
      getItem: async () => remote,
      editItem: async (fields) => {
        await editItem(fields);
        remote = {
          ...remote,
          title: fields.title ?? remote.title,
          descriptionHtml: fields.detail ?? remote.descriptionHtml,
          priceJpy: fields.price ?? remote.priceJpy,
        };
      },
      setStock: async () => undefined,
    }),
    enqueueEbayUpdate,
  });

  async function product(): Promise<typeof productMaster.$inferSelect> {
    return (await db.select().from(productMaster).where(eq(productMaster.id, productId)))[0]!;
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
    otherTenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM product_change_targets WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_changes WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM channel_listings WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM listing_holds WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM ai_listing_draft WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
    remote = { externalId: "100000002", title: "SEKIRO", descriptionHtml: "SEKIRO ps4", priceJpy: 3000, quantity: 1, images, updatedAt: new Date() };
    const [p] = await db
      .insert(productMaster)
      .values({
        tenantId,
        sku: "base-100000002",
        sourceChannel: "base",
        title: remote.title,
        descriptionJa: remote.descriptionHtml,
        priceJpy: remote.priceJpy,
        images,
        contentHash: contentHash({ title: remote.title, descriptionHtml: remote.descriptionHtml, priceJpy: remote.priceJpy, images }),
      })
      .returning({ id: productMaster.id });
    productId = p!.id;
    await db.insert(aiListingDraft).values({
      tenantId,
      productId,
      sourceContentHash: "x",
      titleEn: "Sekiro PS4",
      descriptionHtmlEn: "<p>Sekiro</p>",
      categoryCandidates: [],
      itemSpecifics: {},
      condition: "USED_EXCELLENT",
      confidenceFlags: {},
    });
    await db.insert(channelListings).values({ tenantId, productId, channel: "ebay", status: "published", externalId: "base-100000002", publishedAt: new Date("2026-12-01T00:00:00Z") });
    editItem.mockReset().mockResolvedValue(undefined);
    enqueueEbayUpdate.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["product_change_targets", "product_changes", "channel_listings", "listing_holds", "ai_listing_draft", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  describe("two people with the same product open", () => {
    const edit = async (body: unknown) => editProduct(deps(), productId, validateProductEdit(body));

    it("does not put an old screen's text over what the other one just saved", async () => {
      await edit({ titleEn: "Sekiro Shadows Die Twice PS4", seen: { titleEn: "Sekiro PS4" } });
      await expect(edit({ titleEn: "Sekiro PS4 Game", seen: { titleEn: "Sekiro PS4" } })).rejects.toMatchObject({ code: "changed_meanwhile", message: expect.stringContaining("英語の商品名") });
      const [draft] = await db.select().from(aiListingDraft).where(eq(aiListingDraft.productId, productId));
      expect(draft!.titleEn).toBe("Sekiro Shadows Die Twice PS4");
    });

    it("sends BASE nothing at all when one of the fields moved, and names it", async () => {
      await edit({ priceJpy: 3500, seen: { priceJpy: 3000 } });
      editItem.mockClear();
      await expect(edit({ titleJa: "隻狼", priceJpy: 2800, seen: { titleJa: "SEKIRO", priceJpy: 3000 } })).rejects.toMatchObject({ message: expect.stringMatching(/^価格は/) });
      expect(editItem).not.toHaveBeenCalled();
      expect(await product()).toMatchObject({ title: "SEKIRO", priceJpy: 3500 });
    });

    it("lets each save a different field, the same value twice, and a save made over the newest text", async () => {
      await edit({ titleJa: "隻狼", seen: { titleJa: "SEKIRO" } });
      expect(await edit({ priceJpy: 3500, seen: { priceJpy: 3000 } })).toMatchObject({ base: { status: "applied" } });
      // The answer to the first press never came: pressed again, there is nothing left to do.
      expect(await edit({ titleJa: "隻狼", seen: { titleJa: "SEKIRO" } })).toMatchObject({ changeId: null });
      expect(await edit({ titleJa: "SEKIRO 隻狼", seen: { titleJa: "隻狼" } })).toMatchObject({ base: { status: "applied" } });
      expect(await product()).toMatchObject({ title: "SEKIRO 隻狼", priceJpy: 3500 });
    });

    it("refuses a seen value that is not one, rather than saving without the check", () => {
      for (const seen of [null, "x", [], { titleEn: 3 }, { priceJpy: "3000" }]) {
        expect(() => validateProductEdit({ titleEn: "a", seen })).toThrow(/画面を読み込み直して/);
      }
    });
  });

  it("leaves the English of a listing the seller made on eBay alone when the Japanese is edited, and says so", async () => {
    await db.update(channelListings).set({ publishedAt: null }).where(eq(channelListings.productId, productId));
    const redraft = vi.fn<(productId: string) => Promise<void>>().mockResolvedValue(undefined);
    const r = await editProduct({ ...deps(), redraft }, productId, { titleJa: "PS4 ストリートファイター6" });
    expect(r).toMatchObject({ base: { status: "applied" }, ebay: { status: "sellers_own" } });
    expect(redraft).toHaveBeenCalledExactlyOnceWith(productId);
    // English the seller writes here does go there.
    expect(await editProduct({ ...deps(), redraft }, productId, { titleEn: "Street Fighter 6 PS4" })).toMatchObject({ ebay: { status: "queued" } });
  });

  it("writes a Japanese title to BASE, then to the product, and has the English regenerated for eBay", async () => {
    const r = await editProduct(deps(), productId, { titleJa: "PS4 ストリートファイター6" });

    expect(editItem).toHaveBeenCalledWith({ title: "PS4 ストリートファイター6", detail: undefined, price: undefined });
    expect(r.base).toEqual({ status: "applied" });
    const p = await product();
    expect(p.title).toBe("PS4 ストリートファイター6");
    // The hash BASE now reports, so the next poll sees nothing new.
    expect(p.contentHash).toBe(contentHash({ title: remote.title, descriptionHtml: remote.descriptionHtml, priceJpy: remote.priceJpy, images }));
    expect(r.ebay).toEqual({ status: "regenerating" });
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(productId, null);
    const [change] = await listProductChanges(db, tenantId, productId);
    expect(change!.fields).toEqual({ titleJa: { before: "SEKIRO", after: "PS4 ストリートファイター6" } });
    expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([["base", "applied"]]);
  });

  it("has a held eBay draft evaluated again when the Japanese is fixed here, and only then", async () => {
    // The first real listing: on BASE, held for eBay because the text said 新品 but showed wear.
    await db.execute(sql`DELETE FROM channel_listings WHERE tenant_id = ${tenantId}`);
    const recheckHold = vi.fn<(productId: string) => Promise<void>>().mockResolvedValue(undefined);

    // Not held: nothing to evaluate again.
    const plain = await editProduct({ ...deps(), recheckHold }, productId, { descriptionJa: "SEKIRO ps4 ディスクに小傷" });
    expect(plain.ebay).toBeUndefined();
    expect(recheckHold).not.toHaveBeenCalled();

    await db.insert(listingHolds).values({ productId, tenantId, contentHash: "x", gaps: ["ambiguous_condition"], reason: "needs_merchant" });
    const fixed = await editProduct({ ...deps(), recheckHold }, productId, { descriptionJa: "SEKIRO ps4 ディスクに小傷\n\n【商品の状態】やや傷や汚れあり" });
    expect(fixed.base).toEqual({ status: "applied" });
    expect(fixed.ebay).toEqual({ status: "rechecking" });
    expect(recheckHold).toHaveBeenCalledWith(productId);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();

    // A price-only edit does not change what the draft is made from.
    recheckHold.mockClear();
    await editProduct({ ...deps(), recheckHold }, productId, { priceJpy: 3500 });
    expect(recheckHold).not.toHaveBeenCalled();
  });

  it("writes the English of a product waiting for approval again when its Japanese is edited here", async () => {
    // Waiting, never on eBay: BASE will hold what was saved here, so no poll notices a change.
    await db.execute(sql`UPDATE channel_listings SET status = 'pending_approval', external_id = NULL WHERE tenant_id = ${tenantId} AND channel = 'ebay'`);
    const redraft = vi.fn<(productId: string) => Promise<void>>().mockResolvedValue(undefined);
    const r = await editProduct({ ...deps(), redraft }, productId, { descriptionJa: "SEKIRO ps4\n刻印 : 925" });
    expect(r.ebay).toEqual({ status: "redrafting" });
    expect(redraft).toHaveBeenCalledExactlyOnceWith(productId);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();

    // The price alone, or English written in the same save, leaves the English as it is.
    redraft.mockClear();
    await editProduct({ ...deps(), redraft }, productId, { priceJpy: 4200 });
    await editProduct({ ...deps(), redraft }, productId, { descriptionJa: "SEKIRO ps4 帯なし", descriptionHtmlEn: "<p>No obi</p>" });
    expect(redraft).not.toHaveBeenCalled();
  });

  it("sends an English edit to eBay with the change recorded, without touching BASE", async () => {
    const r = await editProduct(deps(), productId, { titleEn: "Street Fighter 6 PS4 Capcom" });

    expect(editItem).not.toHaveBeenCalled();
    expect(r.ebay).toEqual({ status: "queued" });
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(productId, r.changeId);
    const [draft] = await db.select().from(aiListingDraft).where(eq(aiListingDraft.productId, productId));
    expect(draft).toMatchObject({
      titleEn: "Street Fighter 6 PS4 Capcom",
      // Tied to the Japanese it was written for, so a regeneration keeps it (see keptHumanEnglish).
      humanCorrectedFields: { titleEn: "Street Fighter 6 PS4 Capcom", basisJa: japaneseBasis({ title: "SEKIRO", descriptionJa: "SEKIRO ps4" }) },
    });
    // The draft now describes the product as it is, so eBay's sync does not send it back to the AI.
    expect(draft!.sourceContentHash).toBe((await product()).contentHash);
    const [change] = await listProductChanges(db, tenantId, productId);
    expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([["ebay", "pending"]]);
  });

  it("does not overwrite BASE when BASE changed after the last import, and leaves the product as it was", async () => {
    remote = { ...remote, title: "SEKIRO 中古" };
    const before = await product();

    const r = await editProduct(deps(), productId, { titleJa: "ストリートファイター6", priceJpy: 3500 });

    expect(r.base!.status).toBe("conflict");
    expect(r.base!.message).toMatch(/上書きしませんでした/);
    expect(editItem).not.toHaveBeenCalled();
    expect(await product()).toMatchObject({ title: before.title, priceJpy: before.priceJpy, contentHash: before.contentHash });
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();
  });

  it("has the English of a product not on eBay written again when a failed edit is sent again", async () => {
    await db.update(channelListings).set({ status: "pending_approval", externalId: null }).where(eq(channelListings.productId, productId));
    const redraft = vi.fn<(productId: string) => Promise<void>>().mockResolvedValue(undefined);
    const recheckHold = vi.fn<(productId: string) => Promise<void>>().mockResolvedValue(undefined);
    const all = { ...deps(), redraft, recheckHold };
    const failing = async (edit: Parameters<typeof editProduct>[2]) => {
      editItem.mockRejectedValueOnce(new Error("BASE 500"));
      const r = await editProduct(all, productId, edit);
      expect(r.base?.status).toBe("failed");
      return r.changeId!;
    };
    const first = await failing({ descriptionJa: "SEKIRO ps4\n刻印 : 925" });
    expect(redraft).not.toHaveBeenCalled();
    expect((await retryProductChange(all, first)).ebay).toEqual({ status: "redrafting" });
    expect(redraft).toHaveBeenCalledExactlyOnceWith(productId);

    expect((await retryProductChange(all, await failing({ priceJpy: 4200 }))).ebay).toBeUndefined();
    await db.insert(listingHolds).values({ tenantId, productId, gaps: ["condition"], missingAspects: [], reason: "needs_merchant", contentHash: "x" });
    expect((await retryProductChange(all, await failing({ descriptionJa: "SEKIRO ps4 新品" }))).ebay).toEqual({ status: "rechecking" });
    expect([redraft.mock.calls.length, recheckHold.mock.calls.length]).toEqual([1, 1]);
  });

  it("records a BASE failure, retries only that, and sends the new price to eBay once BASE has it", async () => {
    editItem.mockRejectedValueOnce(new Error("BASE API error 503: busy"));
    const r = await editProduct(deps(), productId, { priceJpy: 3500 });
    expect(r.base!.status).toBe("failed");
    expect(r.base!.message).toMatch(/BASE が一時的に応答しませんでした/);
    expect((await product()).priceJpy).toBe(3000);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();

    const retried = await retryProductChange(deps(), r.changeId!);
    expect(retried.base).toEqual({ status: "applied" });
    expect((await product()).priceJpy).toBe(3500);
    expect(retried.ebay).toEqual({ status: "queued" });
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(productId, r.changeId);

    // Applied once: it is never sent to BASE again.
    await expect(retryProductChange(deps(), r.changeId!)).rejects.toMatchObject({ code: "not_retryable" });
    expect(editItem).toHaveBeenCalledTimes(2);
  });

  it("sends a price-only edit to BASE and then eBay, recorded on both", async () => {
    const r = await editProduct(deps(), productId, { priceJpy: 3200 });
    expect(r.base).toEqual({ status: "applied" });
    expect(r.ebay).toEqual({ status: "queued" });
    const [change] = await listProductChanges(db, tenantId, productId);
    expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([
      ["base", "applied"],
      ["ebay", "pending"],
    ]);
  });

  it("undoes an edit made here: the earlier title and price go back to BASE as a new recorded edit", async () => {
    const first = await editProduct(deps(), productId, { titleJa: "PS4 ストリートファイター6", priceJpy: 3500 });
    editItem.mockClear();
    const r = await restoreProductChange(deps(), productId, first.changeId!);
    expect(editItem).toHaveBeenCalledWith({ title: "SEKIRO", detail: undefined, price: 3000 });
    expect(r.base).toEqual({ status: "applied" });
    expect(await product()).toMatchObject({ title: "SEKIRO", priceJpy: 3000 });
    const [latest] = await listProductChanges(db, tenantId, productId);
    expect(latest).toMatchObject({ id: r.changeId, source: "admin", fields: { titleJa: { before: "PS4 ストリートファイター6", after: "SEKIRO" } } });
    // Undoing it again finds nothing left to change.
    await expect(restoreProductChange(deps(), productId, first.changeId!)).rejects.toMatchObject({ code: "nothing_to_restore" });
  });

  it("undoes a change made on BASE, but never over a newer change on BASE", async () => {
    // The seller lowered the price on BASE; the import recorded it and took the new price.
    const changeId = await recordChangeFromBase(db, {
      tenantId,
      productId,
      before: { title: "SEKIRO", descriptionJa: "SEKIRO ps4", priceJpy: 3000 },
      after: { title: "SEKIRO", descriptionJa: "SEKIRO ps4", priceJpy: 2500 },
      baseContentHash: "h",
    });
    remote = { ...remote, priceJpy: 2500 };
    await db
      .update(productMaster)
      .set({ priceJpy: 2500, contentHash: contentHash({ title: remote.title, descriptionHtml: remote.descriptionHtml, priceJpy: 2500, images }) })
      .where(eq(productMaster.id, productId));

    // BASE changed again before the undo: nothing is overwritten.
    remote = { ...remote, priceJpy: 2000 };
    const blocked = await restoreProductChange(deps(), productId, changeId!);
    expect(blocked.base?.status).toBe("conflict");
    expect(editItem).not.toHaveBeenCalled();

    remote = { ...remote, priceJpy: 2500 };
    const r = await restoreProductChange(deps(), productId, changeId!);
    expect(r.base).toEqual({ status: "applied" });
    expect(editItem).toHaveBeenCalledWith({ title: undefined, detail: undefined, price: 3000 });
    expect(r.ebay).toEqual({ status: "queued" });
  });

  it("refuses a change of another product or another tenant", async () => {
    const first = await editProduct(deps(), productId, { priceJpy: 3500 });
    await expect(restoreProductChange(deps(), "00000000-0000-4000-8000-000000000000", first.changeId!)).rejects.toMatchObject({ code: "change_not_found" });
    await expect(restoreProductChange({ ...deps(), tenantId: otherTenantId }, productId, first.changeId!)).rejects.toMatchObject({ code: "change_not_found" });
  });

  it("records nothing for an edit that changes nothing, and refuses another tenant's product", async () => {
    expect(await editProduct(deps(), productId, { titleJa: "SEKIRO", titleEn: "Sekiro PS4" })).toEqual({ changeId: null, fields: {} });
    expect(await listProductChanges(db, tenantId, productId)).toEqual([]);
    await expect(editProduct({ ...deps(), tenantId: otherTenantId }, productId, { titleJa: "x" })).rejects.toMatchObject({ code: "product_not_found" });
  });
});
