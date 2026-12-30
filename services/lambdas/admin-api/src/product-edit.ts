/**
 * V2 一元管理: an edit made in the admin screen, written to BASE and eBay.
 *
 * - Japanese title, description and price are the BASE item's own. They are written to BASE
 *   first, right away, and only then to this service's product record. Before writing, BASE's
 *   current item is compared with what this service last read from it: if BASE was changed
 *   in the meantime, nothing is overwritten and the edit is marked as a conflict.
 * - English title and description are eBay's. They go onto the product's draft at once and
 *   reach eBay through the existing eBay sync (with its profit and safety checks).
 * - A Japanese text edit without new English text sends the eBay listing back through the
 *   usual path: the English is regenerated from the new Japanese before eBay is updated.
 * - Every edit is recorded field by field with where it reached. A channel that took the edit
 *   is never sent it again; only a failed channel can be retried.
 * - A product listed from this service to eBay alone (its home is eBay, not BASE) has no BASE
 *   item: the product record itself is the master, so the Japanese edit is written there and
 *   reaches eBay the same way (English regenerated from it, or the price sent).
 */
import { appendBaseTemplate, type ExternalProduct, pickTemplate } from "@ai-ec/core";
import {
  aiListingDraft,
  applyEnglishEdit,
  baseItemContentHash,
  applyJapaneseEdit,
  channelListings,
  diffProductEdit,
  editUndoing,
  ENGLISH_FIELDS,
  getProductChange,
  JAPANESE_FIELDS,
  listListingTemplates,
  productChangeTargets,
  productMaster,
  recordProductChange,
  reopenFailedTarget,
  settleChangeTarget,
  listingHolds,
  type Database,
  type FieldDiff,
  type ProductEdit,
} from "@ai-ec/db";
import { and, desc, eq } from "drizzle-orm";
import { baseRefusal } from "./base-refusal.js";

/** BASE item access for one product, already authorized. */
export interface BaseItemAccess {
  getItem(): Promise<ExternalProduct | null>;
  editItem(fields: { title?: string; detail?: string; price?: number }): Promise<void>;
  /** items/edit with stock: sets the item's stock on BASE. */
  setStock(stock: number): Promise<void>;
}

export interface ProductEditDeps {
  db: Database;
  tenantId: string;
  actor: string;
  /** Connects to the tenant's BASE shop for this item, or null when BASE is not connected. */
  baseItem: (externalItemId: string) => Promise<BaseItemAccess | null>;
  /** Queues an eBay update. With a changeId its outcome is recorded on that edit. */
  enqueueEbayUpdate: (productId: string, changeId: string | null) => Promise<void>;
  /**
   * Has a product whose eBay draft is held evaluated again (the same as 再判定). Without it, a
   * held product edited here stays held until the merchant presses 再判定.
   */
  recheckHold?: (productId: string) => Promise<void>;
  /**
   * Has the English of a product not on eBay yet written again from the Japanese just saved.
   * It waits for the seller's approval, auto-publish or not.
   */
  redraft?: (productId: string) => Promise<void>;
}

export const EBAY_TITLE_MAX = 80;

/** The highest price taken, here and for a new listing: past the column's limit, BASE would be changed and this service not. */
export const MAX_PRICE_JPY = 99_999_999;

export class ProductEditError extends Error {
  constructor(
    readonly code:
      | "product_not_found"
      | "invalid_edit"
      | "no_draft"
      | "base_not_connected"
      | "not_a_base_product"
      | "change_not_found"
      | "not_retryable"
      | "nothing_to_restore"
      | "stock_changed"
      /** BASE did not say what it holds now. */
      | "base_unread"
      /** Putting away a product deleted on BASE (gone-from-base.ts): still on eBay, on BASE after all, or being worked on. */
      | "on_ebay"
      | "still_on_base"
      | "job_in_progress"
      /** A field is no longer what the screen showed when the seller typed over it. */
      | "changed_meanwhile"
      | "stock_busy"
      | "has_variations"
      | "photos_changed"
      | "photo_not_added"
      /** BASE has it, this service could not record it: sent again, it would be there twice. */
      | "photo_on_base"
      | "ebay_not_connected",
    message: string,
  ) {
    super(message);
    this.name = "ProductEditError";
  }
}

export type TargetOutcome = "applied" | "failed" | "conflict" | "queued";

export interface ProductEditResult {
  /** Null when the edit changed nothing. */
  changeId: string | null;
  fields: FieldDiff;
  base?: { status: TargetOutcome; message?: string };
  /** "queued": sent to eBay, result recorded later. "regenerating": the English is rewritten from
   *  the new Japanese first. "redrafting": the same for a product waiting for approval. */
  ebay?: { status: "queued" | "regenerating" | "not_listed" | "rechecking" | "redrafting" | "sellers_own" };
}

/** An edit, and what the screen showed in those fields when it was typed. */
export type SeenEdit = ProductEdit & { seen?: ProductEdit };

const FIELD_NAME: Record<keyof ProductEdit, string> = {
  titleJa: "商品名(日本語)",
  descriptionJa: "商品説明(日本語)",
  priceJpy: "価格",
  titleEn: "英語の商品名",
  descriptionHtmlEn: "英語の商品説明",
};

/** Compared as it is, never sent anywhere: only its shape matters. */
function seenFields(raw: unknown): ProductEdit {
  const names = Object.keys(FIELD_NAME) as Array<keyof ProductEdit>;
  const fine =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) &&
    names.every((k) => (raw as ProductEdit)[k] === undefined || typeof (raw as ProductEdit)[k] === (k === "priceJpy" ? "number" : "string"));
  if (!fine) throw new ProductEditError("invalid_edit", "保存できませんでした。画面を読み込み直してから、もう一度保存してください。");
  return Object.fromEntries(names.filter((k) => (raw as ProductEdit)[k] !== undefined).map((k) => [k, (raw as ProductEdit)[k]]));
}

/** Checks and normalizes the edit. Throws ProductEditError("invalid_edit") with a Japanese reason. */
export function validateProductEdit(raw: unknown): SeenEdit {
  if (typeof raw !== "object" || raw === null) throw new ProductEditError("invalid_edit", "編集内容がありません。");
  const r = raw as Record<string, unknown>;
  const edit: SeenEdit = {};
  if (r.seen !== undefined) edit.seen = seenFields(r.seen);
  const text = (key: "titleJa" | "descriptionJa" | "titleEn" | "descriptionHtmlEn", label: string, opts: { required: boolean; max?: number }) => {
    const v = r[key];
    if (v === undefined) return;
    if (typeof v !== "string") throw new ProductEditError("invalid_edit", `${label}は文字で入力してください。`);
    const value = key === "descriptionJa" || key === "descriptionHtmlEn" ? v : v.trim();
    if (opts.required && value.trim() === "") throw new ProductEditError("invalid_edit", `${label}を入力してください。`);
    // BASE refuses 4-byte characters (emoji) in title and detail (docs.thebase.in items/add).
    if ((key === "titleJa" || key === "descriptionJa") && /[\u{10000}-\u{10FFFF}]/u.test(value)) {
      throw new ProductEditError("invalid_edit", `${label}に絵文字などの特殊な文字は使えません(BASE が受け付けません)。`);
    }
    if (opts.max !== undefined && value.length > opts.max) {
      throw new ProductEditError("invalid_edit", `${label}は${opts.max}文字以内にしてください(今は${value.length}文字)。`);
    }
    edit[key] = value;
  };
  text("titleJa", "商品名(日本語)", { required: true });
  text("descriptionJa", "商品説明(日本語)", { required: false });
  text("titleEn", "英語の商品名", { required: true, max: EBAY_TITLE_MAX });
  text("descriptionHtmlEn", "英語の商品説明", { required: true });
  if (r.priceJpy !== undefined) {
    const n = r.priceJpy;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
      throw new ProductEditError("invalid_edit", "価格(円)は1以上の整数で入力してください。");
    }
    if (n > MAX_PRICE_JPY) throw new ProductEditError("invalid_edit", `価格(円)は${MAX_PRICE_JPY.toLocaleString("en-US")}円までです。`);
    edit.priceJpy = n;
  }
  return edit;
}

export function baseItemIdOf(sku: string): string | null {
  return sku.startsWith("base-") ? sku.slice("base-".length) : null;
}

/**
 * Where a product's own content lives: "base" for a BASE item (BASE holds it), "app" for a
 * product made here for eBay alone (this service holds it), null for anything else (a product
 * from another channel, edited there).
 */
export function productHome(product: { sourceChannel: string; sku: string }): "base" | "app" | null {
  if (product.sourceChannel === "base" && baseItemIdOf(product.sku)) return "base";
  if (product.sourceChannel === "ebay" && product.sku.startsWith("app-")) return "app";
  return null;
}

export async function loadProduct(db: Database, tenantId: string, productId: string) {
  const [product] = await db
    .select()
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) throw new ProductEditError("product_not_found", "商品が見つかりません。");
  return product;
}

export async function isEbayPublished(db: Database, tenantId: string, productId: string): Promise<boolean> {
  const [listing] = await db
    .select({ status: channelListings.status, externalId: channelListings.externalId })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  return listing?.status === "published" && Boolean(listing.externalId);
}

/** On eBay, but not put there by this service: made on eBay by the seller and linked here. */
async function isSellersOwnOnEbay(db: Database, tenantId: string, productId: string): Promise<boolean> {
  const [listing] = await db
    .select({ publishedAt: channelListings.publishedAt })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  return listing?.publishedAt === null;
}

function japanesePart(fields: FieldDiff): { titleJa?: string; descriptionJa?: string; priceJpy?: number } {
  return {
    ...(fields.titleJa ? { titleJa: fields.titleJa.after as string } : {}),
    ...(fields.descriptionJa ? { descriptionJa: fields.descriptionJa.after as string } : {}),
    ...(fields.priceJpy ? { priceJpy: fields.priceJpy.after as number } : {}),
  };
}

/**
 * Writes the Japanese part to BASE when BASE still holds what this service last read, then to
 * the product record. Settles the change's BASE target and returns its outcome.
 */
async function applyToBase(
  deps: ProductEditDeps,
  product: { id: string; sku: string; contentHash: string },
  changeId: string,
  fields: FieldDiff,
): Promise<{ status: "applied" | "failed" | "conflict"; message?: string; newHash?: string }> {
  const { db, tenantId } = deps;
  const itemId = baseItemIdOf(product.sku)!;
  const settle = async (status: "applied" | "failed" | "conflict", message?: string) => {
    await settleChangeTarget(db, tenantId, changeId, "base", status, message ?? null);
    return { status, message };
  };
  let access: BaseItemAccess | null;
  try {
    access = await deps.baseItem(itemId);
  } catch (err) {
    return settle("failed", `BASE に接続できませんでした: ${baseRefusal(err)}`);
  }
  if (!access) return settle("failed", "BASE が接続されていません。");
  try {
    const remote = await access.getItem();
    if (!remote) return settle("failed", "BASE にこの商品が見つかりません(削除された可能性があります)。");
    if (baseItemContentHash(remote) !== product.contentHash) {
      return settle(
        "conflict",
        "BASE 側で商品が先に変更されていたため、上書きしませんでした。数分後に BASE の内容が取り込まれてから、もう一度編集してください。",
      );
    }
    const ja = japanesePart(fields);
    await access.editItem({ title: ja.titleJa, detail: ja.descriptionJa, price: ja.priceJpy });
    const newHash = await applyJapaneseEdit(db, tenantId, product.id, ja);
    const settled = await settle("applied");
    return { ...settled, newHash };
  } catch (err) {
    return settle("failed", `BASE への反映に失敗しました: ${baseRefusal(err)}`);
  }
}

/** The BASE item a product of this service's own is listed as on BASE, if it is. */
export async function baseListingIdOf(db: Database, tenantId: string, productId: string): Promise<string | null> {
  const [row] = await db
    .select({ status: channelListings.status, externalId: channelListings.externalId })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "base")))
    .limit(1);
  return row?.status === "published" && row.externalId ? row.externalId : null;
}

/**
 * Writes a product of this service's own to its BASE listing: this service holds the content,
 * so BASE is sent the product's current Japanese fields that the change touched (a retry sends
 * what is current then, never an older value). The shop's BASE template stays at the end of
 * the description when the item has it.
 */
async function applyToAppBase(
  deps: ProductEditDeps,
  productId: string,
  itemId: string,
  changeId: string,
  changed: string[],
): Promise<{ status: "applied" | "failed"; message?: string }> {
  const { db, tenantId } = deps;
  const settle = async (status: "applied" | "failed", message?: string) => {
    await settleChangeTarget(db, tenantId, changeId, "base", status, message ?? null);
    return { status, ...(message ? { message } : {}) };
  };
  try {
    const access = await deps.baseItem(itemId);
    if (!access) return settle("failed", "BASE が接続されていません。");
    const product = await loadProduct(db, tenantId, productId);
    let detail: string | undefined;
    if (changed.includes("descriptionJa")) {
      const remote = await access.getItem();
      if (!remote) return settle("failed", "BASE にこの商品が見つかりません(削除された可能性があります)。");
      const template = pickTemplate(await listListingTemplates(db, tenantId, "base"), null)?.body;
      const hadTemplate = Boolean(template && appendBaseTemplate(remote.descriptionHtml, template) === remote.descriptionHtml);
      detail = hadTemplate ? appendBaseTemplate(product.descriptionJa, template) : product.descriptionJa;
    }
    await access.editItem({
      ...(changed.includes("titleJa") ? { title: product.title } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(changed.includes("priceJpy") ? { price: product.priceJpy } : {}),
    });
    return settle("applied");
  } catch (err) {
    return settle("failed", `BASE への反映に失敗しました: ${baseRefusal(err)}`);
  }
}

/** Adds an eBay target to the change and queues the update. */
export async function sendToEbay(deps: ProductEditDeps, productId: string, changeId: string): Promise<void> {
  await deps.db
    .insert(productChangeTargets)
    .values({ changeId, tenantId: deps.tenantId, productId, channel: "ebay" })
    .onConflictDoNothing();
  await deps.enqueueEbayUpdate(productId, changeId);
}

/** Applies one admin-screen edit. Throws ProductEditError for an edit that cannot be made at all. */
export async function editProduct(deps: ProductEditDeps, productId: string, edit: SeenEdit): Promise<ProductEditResult> {
  const { db, tenantId } = deps;
  const product = await loadProduct(db, tenantId, productId);
  const [draft] = await db
    .select()
    .from(aiListingDraft)
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, productId)))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(1);

  const fields = diffProductEdit(
    {
      titleJa: product.title,
      descriptionJa: product.descriptionJa,
      priceJpy: product.priceJpy,
      titleEn: draft?.titleEn ?? null,
      descriptionHtmlEn: draft?.descriptionHtmlEn ?? null,
    },
    edit,
  );
  if (Object.keys(fields).length === 0) return { changeId: null, fields };

  // Someone else (or another window) saved one of these fields after this screen read it: their
  // text would be gone without either of them knowing.
  const moved = (Object.keys(fields) as Array<keyof ProductEdit>).filter((k) => edit.seen?.[k] !== undefined && edit.seen[k] !== (fields[k]!.before ?? ""));
  if (moved.length > 0) {
    throw new ProductEditError(
      "changed_meanwhile",
      `${moved.map((k) => FIELD_NAME[k]).join("と")}は、この画面を開いたあとに変わっていたため、保存しませんでした。打った内容は残っています。今の内容を見比べてから、もう一度保存してください。`,
    );
  }

  const japaneseChanged = JAPANESE_FIELDS.some((f) => fields[f]);
  const englishChanged = ENGLISH_FIELDS.some((f) => fields[f]);
  if (englishChanged && !draft) throw new ProductEditError("no_draft", "英語の下書きがまだありません。下書きができてから編集してください。");
  const home = productHome(product);
  if (japaneseChanged && !home) {
    throw new ProductEditError("not_a_base_product", "この商品は BASE の商品ではないため、日本語の内容は編集できません。");
  }
  // A product of this service's own that is also listed on BASE (sent there directly).
  const appBaseItem = home === "app" && japaneseChanged ? await baseListingIdOf(db, tenantId, productId) : null;

  const changeId = await recordProductChange(db, {
    tenantId,
    productId,
    source: "admin",
    actor: deps.actor,
    fields,
    baseContentHash: product.contentHash,
    channels: japaneseChanged && (home === "base" || appBaseItem) ? ["base"] : [],
  });

  const result: ProductEditResult = { changeId, fields };
  let currentHash = product.contentHash;
  let currentPrice = product.priceJpy;
  let japaneseApplied = false;
  if (japaneseChanged && home === "app") {
    // No BASE behind it: this service's record is the product's content.
    currentHash = await applyJapaneseEdit(db, tenantId, productId, japanesePart(fields));
    currentPrice = (fields.priceJpy?.after as number | undefined) ?? product.priceJpy;
    japaneseApplied = true;
    if (appBaseItem) {
      const base = await applyToAppBase(deps, productId, appBaseItem, changeId, Object.keys(fields));
      result.base = { status: base.status, ...(base.message ? { message: base.message } : {}) };
    }
  } else if (japaneseChanged) {
    const base = await applyToBase(deps, product, changeId, fields);
    result.base = { status: base.status, ...(base.message ? { message: base.message } : {}) };
    if (base.status === "applied") {
      japaneseApplied = true;
      currentHash = base.newHash!;
      currentPrice = (fields.priceJpy?.after as number | undefined) ?? product.priceJpy;
    }
  }

  if (englishChanged) {
    // The merchant wrote the English for the product as it now is: the draft describes it, so
    // the Japanese edit made in the same save does not send it back to the AI.
    await applyEnglishEdit(
      db,
      tenantId,
      draft!.id,
      { titleEn: fields.titleEn?.after as string | undefined, descriptionHtmlEn: fields.descriptionHtmlEn?.after as string | undefined },
      { contentHash: currentHash, priceJpy: currentPrice },
      // Written for the Japanese as the merchant meant it in this save: kept through later
      // regenerations while BASE holds that text.
      {
        title: (fields.titleJa?.after as string | undefined) ?? product.title,
        descriptionJa: (fields.descriptionJa?.after as string | undefined) ?? product.descriptionJa,
      },
    );
  }

  if (await isEbayPublished(db, tenantId, productId)) {
    const textChanged = japaneseApplied && (fields.titleJa || fields.descriptionJa);
    if (englishChanged || (japaneseApplied && fields.priceJpy && !textChanged)) {
      await sendToEbay(deps, productId, changeId);
      result.ebay = { status: "queued" };
    } else if (textChanged && (await isSellersOwnOnEbay(db, tenantId, productId))) {
      // Its English is the seller's own, written on eBay: it stays (decision 215). A price
      // changed in the same save goes there, and the draft here follows the Japanese.
      await deps.enqueueEbayUpdate(productId, null);
      if (draft && deps.redraft) await deps.redraft(productId);
      result.ebay = { status: "sellers_own" };
    } else if (textChanged) {
      // The eBay sync sees the English is now older than the Japanese and has it regenerated.
      await deps.enqueueEbayUpdate(productId, null);
      result.ebay = { status: "regenerating" };
    }
  } else {
    const again = japaneseApplied && (fields.titleJa || fields.descriptionJa) ? await writeEnglishAgain(deps, productId, draft !== undefined && !englishChanged) : null;
    if (again) result.ebay = { status: again };
    else if (englishChanged) result.ebay = { status: "not_listed" };
  }
  return result;
}

/** The Japanese text of a product that is not on eBay was changed here: its English follows. */
async function writeEnglishAgain(deps: ProductEditDeps, productId: string, outdatedDraft: boolean): Promise<"rechecking" | "redrafting" | null> {
  if (deps.recheckHold && (await isHeld(deps.db, deps.tenantId, productId))) {
    // Not on eBay because its draft was held (the first real listing: the description said 新品
    // while the photos showed wear). The merchant fixed the Japanese here, so it is evaluated
    // again from the new text.
    await deps.recheckHold(productId);
    return "rechecking";
  }
  if (!outdatedDraft || !deps.redraft) return null;
  // Waiting for approval: the poll sees BASE holding exactly what this service saved, so
  // nothing else would ever notice that the English still says the old thing.
  await deps.redraft(productId);
  return "redrafting";
}

async function isHeld(db: Database, tenantId: string, productId: string): Promise<boolean> {
  const rows = await db
    .select({ id: listingHolds.productId })
    .from(listingHolds)
    .where(and(eq(listingHolds.tenantId, tenantId), eq(listingHolds.productId, productId)))
    .limit(1);
  return rows.length > 0;
}

/** Retries a failed BASE target of an edit (eBay retries itself through its job). */
export async function retryProductChange(deps: ProductEditDeps, changeId: string): Promise<ProductEditResult> {
  const { db, tenantId } = deps;
  const change = await getProductChange(db, tenantId, changeId);
  if (!change) throw new ProductEditError("change_not_found", "変更の記録が見つかりません。");
  // A stock number is never re-sent later: sales may have moved it since. The seller enters it again.
  if ("stock" in (change.fields as Record<string, unknown>)) {
    throw new ProductEditError("not_retryable", "在庫数は、今の在庫を確かめてからもう一度入れてください。");
  }
  if (!(await reopenFailedTarget(db, tenantId, changeId, "base"))) {
    throw new ProductEditError("not_retryable", "やり直せるのは、BASE への反映に失敗した変更だけです。");
  }
  const product = await loadProduct(db, tenantId, change.productId);
  const fields = change.fields as FieldDiff;
  if (productHome(product) === "app") {
    // This service holds the content (eBay already has it): BASE is sent what is current now.
    const itemId = await baseListingIdOf(db, tenantId, product.id);
    if (!itemId) {
      await settleChangeTarget(db, tenantId, changeId, "base", "failed", "この商品は BASE に出品されていません。");
      return { changeId, fields, base: { status: "failed", message: "この商品は BASE に出品されていません。" } };
    }
    const base = await applyToAppBase(deps, product.id, itemId, changeId, Object.keys(fields));
    return { changeId, fields, base: { status: base.status, ...(base.message ? { message: base.message } : {}) } };
  }
  // BASE must still hold what it held when the edit was made, or a newer change would be lost.
  const base = await applyToBase(deps, { ...product, contentHash: change.baseContentHash ?? product.contentHash }, changeId, fields);
  const result: ProductEditResult = { changeId, fields, base: { status: base.status, ...(base.message ? { message: base.message } : {}) } };
  if (base.status === "applied" && (await isEbayPublished(db, tenantId, product.id))) {
    if (fields.titleJa || fields.descriptionJa) {
      await deps.enqueueEbayUpdate(product.id, null);
      result.ebay = { status: "regenerating" };
    } else if (fields.priceJpy) {
      await sendToEbay(deps, product.id, changeId);
      result.ebay = { status: "queued" };
    }
  } else if (base.status === "applied" && (fields.titleJa || fields.descriptionJa)) {
    const [draft] = await db.select({ id: aiListingDraft.id }).from(aiListingDraft).where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, product.id))).limit(1);
    const again = await writeEnglishAgain(deps, product.id, draft !== undefined);
    if (again) result.ebay = { status: again };
  }
  return result;
}

/**
 * V2 履歴・復元: undoes one change from the product's history, whether it was made here or on
 * BASE: each field it changed goes back to its value before. Applied as a new edit through
 * editProduct, so it is recorded, checked against BASE's current content (nothing newer is
 * overwritten) and sent to eBay the same way. The text it restores is checked like any edit.
 */
export async function restoreProductChange(deps: ProductEditDeps, productId: string, changeId: string): Promise<ProductEditResult> {
  const change = await getProductChange(deps.db, deps.tenantId, changeId);
  if (!change || change.productId !== productId) throw new ProductEditError("change_not_found", "変更の記録が見つかりません。");
  const undo = editUndoing(change.fields as FieldDiff);
  if (Object.keys(undo).length === 0) throw new ProductEditError("nothing_to_restore", "この変更には戻せる内容がありません。");
  const result = await editProduct(deps, productId, validateProductEdit(undo));
  if (result.changeId === null) throw new ProductEditError("nothing_to_restore", "すでにこの変更の前の内容になっています。");
  return result;
}
