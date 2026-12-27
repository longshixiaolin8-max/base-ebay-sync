import { contentHash } from "@ai-ec/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import {
  applyEnglishEdit,
  keptSellerChoices,
  withConditionChoice,
  applyJapaneseEdit,
  diffProductEdit,
  editUndoing,
  hasPendingChange,
  japaneseBasis,
  keptHumanEnglish,
  listProductChanges,
  recordChangeFromBase,
  recordProductChange,
  reopenFailedTarget,
  settleChangeTarget,
} from "./product-changes.js";
import { aiListingDraft, productMaster } from "./schema.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-changes-test";

describe("diffProductEdit", () => {
  const current = { titleJa: "旧", descriptionJa: "説明", priceJpy: 1000, titleEn: "Old", descriptionHtmlEn: "<p>d</p>" };
  it("keeps only the fields the edit really changes", () => {
    expect(diffProductEdit(current, { titleJa: "新", priceJpy: 1000, titleEn: "Old" })).toEqual({ titleJa: { before: "旧", after: "新" } });
    expect(diffProductEdit(current, {})).toEqual({});
  });
});

describe("editUndoing", () => {
  it("puts back each changed field's earlier value, leaving out what had none", () => {
    expect(
      editUndoing({
        titleJa: { before: "旧", after: "新" },
        priceJpy: { before: 1000, after: 1200 },
        titleEn: { before: null, after: "New" },
        descriptionHtmlEn: { before: "<p>a</p>", after: "<p>b</p>" },
      }),
    ).toEqual({ titleJa: "旧", priceJpy: 1000, descriptionHtmlEn: "<p>a</p>" });
    expect(editUndoing({})).toEqual({});
  });
});

describe("keptHumanEnglish", () => {
  const ja = { title: "ストリートファイター6", descriptionJa: "PS4 ソフト" };
  it("keeps the merchant's English while the Japanese is the one it was written for", () => {
    const human = { titleEn: "Street Fighter 6 PS4", basisJa: japaneseBasis(ja) };
    expect(keptHumanEnglish(human, ja)).toEqual({ titleEn: "Street Fighter 6 PS4", human });
  });
  it("lets it go once the Japanese changed, or when it was never tied to one", () => {
    expect(keptHumanEnglish({ titleEn: "x", basisJa: japaneseBasis(ja) }, { ...ja, descriptionJa: "PS5 ソフト" })).toBeNull();
    expect(keptHumanEnglish({ titleEn: "x" }, ja)).toBeNull();
    expect(keptHumanEnglish(null, ja)).toBeNull();
    expect(keptHumanEnglish({ basisJa: japaneseBasis(ja), Brand: "Capcom" }, ja)).toBeNull();
  });
});

describe("what a rewrite of the English keeps of the seller's", () => {
  const draft = { human: null, priceUsdCents: 11000, priceSetBy: "merchant", priceJpy: 10000, notes: null };
  const price = (previous: Partial<typeof draft> | Record<string, unknown>, priceJpy = 12000) => keptSellerChoices({ ...draft, ...previous } as never, { priceJpy, condition: "NEW" }).price?.suggestedPriceUsd;
  it("moves the price once, and leaves it when the BASE price it was for is not known", () => {
    expect([price({}), price({}, 10000), price({ priceJpy: null }), price({ priceSetBy: null }), price({ priceUsdCents: null }), price({}, 0), price({ priceJpy: 0 })]).toEqual([13200, 11000, 11000, undefined, undefined, 11000, 11000]);
    expect(keptSellerChoices(undefined, { priceJpy: 1, condition: "NEW" })).toEqual({ price: null, condition: null, internalNotes: null });
  });
  it("keeps the seller's English next to the condition, and ignores a condition eBay does not have", () => {
    const human = withConditionChoice({ titleEn: "Mine" }, "NEW", "USED_GOOD");
    expect(human).toEqual({ titleEn: "Mine", condition: { chosen: "USED_GOOD", instead: "NEW" } });
    expect(withConditionChoice(human, "USED_GOOD", "NEW")).toEqual({ titleEn: "Mine" });
    expect(keptSellerChoices({ ...draft, human: { condition: { chosen: "x", instead: "NEW" } } } as never, { priceJpy: 1, condition: "NEW" }).condition).toBeNull();
  });
});

describe.skipIf(!DATABASE_URL)("product changes (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let otherTenantId: string;
  let productId: string;
  let draftId: string;
  const images = ["https://img.example/1.jpg"];

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const [a] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    const [b] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    tenantId = a!.id;
    otherTenantId = b!.id;
    const [p] = await db
      .insert(productMaster)
      .values({
        tenantId,
        sku: "pc-1",
        sourceChannel: "base",
        title: "SEKIRO",
        descriptionJa: "SEKIRO ps4",
        priceJpy: 3000,
        images,
        contentHash: contentHash({ title: "SEKIRO", descriptionHtml: "SEKIRO ps4", priceJpy: 3000, images }),
      })
      .returning({ id: productMaster.id });
    productId = p!.id;
    const [d] = await db
      .insert(aiListingDraft)
      .values({
        tenantId,
        productId,
        sourceContentHash: "old",
        titleEn: "Sekiro PS4",
        descriptionHtmlEn: "<p>Sekiro</p>",
        categoryCandidates: [],
        itemSpecifics: {},
        condition: "USED_EXCELLENT",
        confidenceFlags: {},
      })
      .returning({ id: aiListingDraft.id });
    draftId = d!.id;
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["product_change_targets", "product_changes", "ai_listing_draft", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("records a change with a pending target per channel, newest first, only for its own tenant", async () => {
    const first = await recordProductChange(db, {
      tenantId,
      productId,
      source: "admin",
      actor: "owner@example.com",
      fields: { titleJa: { before: "SEKIRO", after: "ストリートファイター6" } },
      baseContentHash: "h0",
      channels: ["base", "ebay"],
    });
    const second = await recordProductChange(db, {
      tenantId,
      productId,
      source: "admin",
      actor: "owner@example.com",
      fields: { titleEn: { before: "Sekiro PS4", after: "Street Fighter 6 PS4" } },
      baseContentHash: "h0",
      channels: [],
    });
    const list = await listProductChanges(db, tenantId, productId);
    expect(list.map((c) => c.id)).toEqual([second, first]);
    expect(list[1]!.targets.map((t) => [t.channel, t.status])).toEqual([
      ["base", "pending"],
      ["ebay", "pending"],
    ]);
    expect(await listProductChanges(db, otherTenantId, productId)).toEqual([]);
    expect(await hasPendingChange(db, tenantId, productId, "base")).toBe(true);
  });

  it("records a change made on BASE itself, with no channel to send it to", async () => {
    const before = { title: "旧", descriptionJa: "説明", priceJpy: 1000 };
    expect(await recordChangeFromBase(db, { tenantId, productId, before, after: { ...before }, baseContentHash: "h" })).toBeNull();
    const id = await recordChangeFromBase(db, { tenantId, productId, before, after: { ...before, priceJpy: 900 }, baseContentHash: "h2" });
    const [latest] = await listProductChanges(db, tenantId, productId);
    expect(latest).toMatchObject({ id, source: "base", actor: "BASE", fields: { priceJpy: { before: 1000, after: 900 } }, targets: [] });
    expect(await listProductChanges(db, otherTenantId, productId)).toEqual([]);
  });

  it("never moves an applied target again, and retries only a failed one", async () => {
    const id = await recordProductChange(db, {
      tenantId,
      productId,
      source: "admin",
      actor: "a",
      fields: { priceJpy: { before: 3000, after: 3500 } },
      baseContentHash: "h0",
      channels: ["base", "ebay"],
    });
    expect(await settleChangeTarget(db, tenantId, id, "base", "applied")).toBe(true);
    // A late duplicate report cannot undo it, and it cannot be reopened.
    expect(await settleChangeTarget(db, tenantId, id, "base", "failed", "late")).toBe(false);
    expect(await reopenFailedTarget(db, tenantId, id, "base")).toBe(false);

    expect(await settleChangeTarget(db, tenantId, id, "ebay", "failed", "eBay API 500")).toBe(true);
    // Another tenant cannot touch it.
    expect(await reopenFailedTarget(db, otherTenantId, id, "ebay")).toBe(false);
    expect(await reopenFailedTarget(db, tenantId, id, "ebay")).toBe(true);
    expect(await settleChangeTarget(db, tenantId, id, "ebay", "applied")).toBe(true);

    const view = (await listProductChanges(db, tenantId, productId)).find((c) => c.id === id)!;
    expect(view.targets).toMatchObject([
      { channel: "base", status: "applied", attempts: 1, lastError: null },
      { channel: "ebay", status: "applied", attempts: 2, lastError: null },
    ]);
  });

  it("keeps a conflict as a conflict", async () => {
    const id = await recordProductChange(db, { tenantId, productId, source: "admin", actor: "a", fields: {}, baseContentHash: "h0", channels: ["base"] });
    expect(await settleChangeTarget(db, tenantId, id, "base", "conflict", "changed on BASE")).toBe(true);
    expect(await settleChangeTarget(db, tenantId, id, "base", "applied")).toBe(false);
    expect(await reopenFailedTarget(db, tenantId, id, "base")).toBe(false);
  });

  it("writes the Japanese edit with the hash BASE will report, and the English edit as the merchant's correction", async () => {
    const hash = await applyJapaneseEdit(db, tenantId, productId, { titleJa: "ストリートファイター6", priceJpy: 3500 });
    const [p] = await db.select().from(productMaster).where(eq(productMaster.id, productId));
    expect(p).toMatchObject({ title: "ストリートファイター6", descriptionJa: "SEKIRO ps4", priceJpy: 3500, contentHash: hash });
    expect(hash).toBe(contentHash({ title: "ストリートファイター6", descriptionHtml: "SEKIRO ps4", priceJpy: 3500, images }));

    await applyEnglishEdit(db, tenantId, draftId, { titleEn: "Street Fighter 6 PS4" }, { contentHash: hash, priceJpy: 3500 });
    const [d] = await db.select().from(aiListingDraft).where(eq(aiListingDraft.id, draftId));
    expect(d).toMatchObject({
      titleEn: "Street Fighter 6 PS4",
      descriptionHtmlEn: "<p>Sekiro</p>",
      humanCorrectedFields: { titleEn: "Street Fighter 6 PS4" },
      sourceContentHash: hash,
      sourcePriceJpy: 3500,
    });
    // The dollar price follows the yen price the draft is now marked with, once.
    await db.update(aiListingDraft).set({ suggestedPriceUsd: 7000 }).where(eq(aiListingDraft.id, draftId));
    const price = async () => (await db.select().from(aiListingDraft).where(eq(aiListingDraft.id, draftId)))[0]!.suggestedPriceUsd;
    await applyEnglishEdit(db, tenantId, draftId, { titleEn: "Street Fighter 6 PS4 Game" }, { contentHash: "h2", priceJpy: 5000 });
    expect(await price()).toBe(10000);
    await applyEnglishEdit(db, tenantId, draftId, { titleEn: "Street Fighter 6" }, { contentHash: "h2", priceJpy: 5000 });
    expect(await price()).toBe(10000);
    await expect(applyEnglishEdit(db, otherTenantId, draftId, { titleEn: "x" })).rejects.toThrow(/draft not found/);
  });
});
