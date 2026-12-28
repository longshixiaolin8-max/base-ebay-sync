/**
 * V2 直接出品: the seller lists a new item from this app, to BASE only or to BASE and eBay.
 *
 * - The seller's own entries are what gets listed. Nothing is filled in by AI here: the item's
 *   condition is the seller's choice, written into the BASE description as a fixed phrase that
 *   the rule engine already reads for eBay (detectCondition). The eBay draft is made by the
 *   existing ai-generate worker, rules first, AI only for what rules cannot fill.
 * - Photos never pass through the Worker: the browser uploads them to private storage, BASE is
 *   given signed links and keeps its own copies, and the stored files are deleted afterwards.
 * - Publishing is resumable and runs once at a time (claimNewListingForPublish). Each step is
 *   recorded as soon as it is done, so a publish cut short carries on from where it stopped,
 *   and an item whose creation answer was lost is found by its 商品コード instead of being
 *   created twice. When this request's allowance of outside calls runs out, the listing is
 *   paused and the caller simply publishes again.
 * - The plan's product limit and BASE's 1,000 new items a day are checked before BASE is
 *   touched, under the same per-tenant lock as the BASE import.
 */
import {
  BASE_DAILY_NEW_ITEMS,
  appendBaseTemplate,
  buildBaseDescription,
  pickTemplate,
  conditionPhrase,
  type ExternalProduct,
  getPlanLimits,
  jstDayWindowStart,
  NEW_LISTING_MAX_PHOTOS,
  NEW_LISTING_TARGETS,
  newListingAppSku,
  newListingChannels,
  newListingIdentifier,
  preflightNewListing,
  type PreflightProblem,
  type RuleSourceProduct,
  validateMerchantAspects,
} from "@ai-ec/core";
import {
  claimNewListingForPublish,
  countBaseItemsCreatedSince,
  countManagedProducts,
  countReservedListingSlots,
  createNewListing,
  discardNewListing,
  finishAppEbayProduct,
  finishNewListing,
  getNewListing,
  getTenantBillingStatus,
  insertAppEbayProduct,
  insertImportedBaseProduct,
  publishAppProductOnBase,
  recordAppProductBaseFailure,
  listListingTemplates,
  listNewListings,
  lockProductQuota,
  type NewListingPatch,
  type NewListingRow,
  pauseNewListing,
  recordNewListingProgress,
  setAppProductImage,
  tenantSyncCapabilities,
  updateNewListing,
  channelListings,
  productMaster,
  type Database,
} from "@ai-ec/db";
import { and, eq } from "drizzle-orm";
import { PHOTO_ANALYSIS_MAX_IMAGES, type PhotoAnalysisInput, type PhotoAnalysisResult } from "@ai-ec/ai";
import {
  type EbayReadiness,
  newPhotoPath,
  ownsPhotoPath,
  photoPathPrefix,
  type PhotoStorage,
  type PhotoUploadSlot,
  requiredAspectSpecs,
  saveWordTranslations,
} from "@ai-ec/lambda-shared";
import { countedUploadSlots } from "./photo-quota.js";

/** The tenant's BASE shop, already authorized. */
export interface BaseShop {
  addItem(fields: { title: string; detail: string; price: number; stock: number; identifier: string; visible: 0 | 1 }): Promise<string>;
  addImage(itemId: string, imageNo: number, imageUrl: string): Promise<void>;
  /** Shows the item; with `stock`, sets its stock in the same call. */
  showItem(itemId: string, stock?: number): Promise<void>;
  findItemIdByIdentifier(identifier: string): Promise<string | null>;
  getItem(itemId: string): Promise<ExternalProduct | null>;
}

/** The tenant's eBay account, as far as listing from this app needs it. */
export interface EbayPhotoUploader {
  /** Puts one photo on eBay's picture servers and returns the URL to list it with. */
  uploadImage(image: Uint8Array, mimeType: string, fileName: string): Promise<string>;
}

export interface NewListingDeps {
  db: Database;
  tenantId: string;
  storage: PhotoStorage;
  /**
   * Runs `fn` against the tenant's BASE shop, counted against the shop's API quota. Throws
   * NewListingError("base_not_connected") or ("base_quota").
   */
  withBase<T>(fn: (shop: BaseShop) => Promise<T>): Promise<T>;
  /**
   * Runs `fn` with the tenant's eBay account (for "eBay のみ"). Throws
   * NewListingError("ebay_not_connected").
   */
  withEbay<T>(fn: (ebay: EbayPhotoUploader) => Promise<T>): Promise<T>;
  /**
   * Whether an eBay account is connected. For 「BASE と eBay」 by a seller without eBay, the
   * BASE listing still goes out (channels are independent); the eBay draft waits until eBay
   * is connected instead of being built (and AI spent) for nothing.
   */
  ebayConnected(): Promise<boolean>;
  /** True while this request may still make `n` more outside calls. */
  canCall(n: number): boolean;
  /**
   * 出品時点で eBay に必要な情報: the eBay draft step's own rules run on this listing (see
   * lambda-shared ebay-readiness). Absent = not checked (tests of other steps).
   */
  ebayReadiness?: (listing: NewListingRow) => Promise<EbayReadiness>;
  now?: () => Date;
}

/** Unfinished drafts one shop may keep at once (each can hold photos in storage). */
export const MAX_OPEN_NEW_LISTINGS = 30;

export class NewListingError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "invalid"
      | "not_editable"
      | "busy"
      | "too_many_drafts"
      | "not_allowed"
      | "product_limit"
      | "daily_limit"
      | "photos_missing"
      | "base_not_connected"
      | "base_quota"
      | "base_failed"
      | "ebay_not_connected"
      | "ebay_failed"
      | "ebay_info_needed",
    message: string,
    readonly problems: PreflightProblem[] = [],
  ) {
    super(message);
    this.name = "NewListingError";
  }
}

/** Where one site got to, for 「BASE と eBay」 sent to each site directly. */
export interface ChannelProgress {
  state: "done" | "continuing" | "waiting" | "failed";
  message?: string;
}

export type PublishResult =
  | { status: "published"; productId: string; ebay: "drafting" | "not_requested" | "waiting_for_ebay" }
  /**
   * 「BASE と eBay」: one site is through and the other is not (failed, or waiting for its
   * connection). What went through stays; publishing again carries on with the other only.
   */
  | { status: "partial"; productId: string; base: ChannelProgress; ebay: ChannelProgress }
  /** Stopped for this request; publish again to carry on (nothing failed). */
  | { status: "continuing"; imagesAdded: number; photoCount: number };

/** What the seller sees of a listing. */
export function newListingView(row: NewListingRow, photoUrls?: Array<string | null>) {
  return {
    id: row.id,
    status: row.status,
    target: row.target,
    titleJa: row.titleJa,
    descriptionJa: row.descriptionJa,
    conditionKey: row.conditionKey,
    priceJpy: row.priceJpy,
    stock: row.stock,
    costJpy: row.costJpy,
    photos: row.photos,
    useTemplate: row.useTemplate,
    ...(photoUrls ? { photoUrls } : {}),
    onBase: row.baseItemId !== null,
    imagesAdded: row.imagesAdded,
    productId: row.productId,
    lastError: row.lastError,
    // Once the BASE item exists the entries are fixed: the item is edited on its product page.
    editable: notStarted(row) && (row.status === "draft" || row.status === "failed"),
    problems: preflightNewListing(fieldsOf(row)),
    updatedAt: row.updatedAt,
  };
}

/** Nothing is on any site yet: no BASE item, and (eBay only) no product made for eBay. */
function notStarted(row: NewListingRow): boolean {
  return row.baseItemId === null && row.productId === null;
}

function fieldsOf(row: NewListingRow) {
  return {
    titleJa: row.titleJa,
    descriptionJa: row.descriptionJa,
    conditionKey: row.conditionKey,
    priceJpy: row.priceJpy,
    stock: row.stock,
    target: row.target,
    photoCount: row.photos.length,
  };
}

/** Checks the fields the seller saved. Throws NewListingError("invalid") with a Japanese reason. */
export function validateNewListingPatch(raw: unknown, tenantId: string, listingId: string): NewListingPatch {
  if (typeof raw !== "object" || raw === null) throw new NewListingError("invalid", "保存する内容がありません。");
  const r = raw as Record<string, unknown>;
  const patch: NewListingPatch = {};
  const bad = (message: string): never => {
    throw new NewListingError("invalid", message);
  };
  if (r.target !== undefined) {
    if (typeof r.target !== "string" || !(NEW_LISTING_TARGETS as readonly string[]).includes(r.target)) bad("出品先を選んでください。");
    patch.target = r.target as string;
  }
  if (r.titleJa !== undefined) {
    if (typeof r.titleJa !== "string") bad("商品名は文字で入力してください。");
    patch.titleJa = (r.titleJa as string).trim();
  }
  if (r.descriptionJa !== undefined) {
    if (typeof r.descriptionJa !== "string") bad("商品説明は文字で入力してください。");
    patch.descriptionJa = r.descriptionJa as string;
  }
  if (r.conditionKey !== undefined) {
    if (r.conditionKey !== null && (typeof r.conditionKey !== "string" || !conditionPhrase(r.conditionKey))) bad("商品の状態を選び直してください。");
    patch.conditionKey = r.conditionKey as string | null;
  }
  const int = (key: "priceJpy" | "stock" | "costJpy", min: number, nullable: boolean, message: string) => {
    const v = r[key];
    if (v === undefined) return;
    if (v === null && nullable) {
      (patch as Record<string, unknown>)[key] = null;
      return;
    }
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > 99_999_999) bad(message);
    (patch as Record<string, unknown>)[key] = v;
  };
  int("priceJpy", 1, true, "価格(円)は1以上の整数で入力してください。");
  int("stock", 1, false, "在庫数は1以上の整数で入力してください。");
  int("costJpy", 0, true, "仕入れ値(円)は0以上の整数で入力してください。");
  if (r.photos !== undefined) {
    const photos = r.photos;
    if (!Array.isArray(photos) || photos.some((p) => typeof p !== "string")) bad("写真の指定が正しくありません。");
    const list = photos as string[];
    if (list.length > NEW_LISTING_MAX_PHOTOS) bad(`写真は${NEW_LISTING_MAX_PHOTOS}枚までです。`);
    if (new Set(list).size !== list.length) bad("同じ写真が2回指定されています。");
    // Only photos uploaded for this very listing: one shop can never point BASE at another's.
    if (list.some((p) => !ownsPhotoPath(tenantId, listingId, p))) bad("この出品の写真ではないものが含まれています。");
    patch.photos = list;
  }
  if (r.useTemplate !== undefined) {
    if (typeof r.useTemplate !== "boolean") bad("定型文を付けるかどうかの指定が正しくありません。");
    patch.useTemplate = r.useTemplate as boolean;
  }
  return patch;
}

export async function startNewListing(deps: Pick<NewListingDeps, "db" | "tenantId">): Promise<NewListingRow> {
  const open = (await listNewListings(deps.db, deps.tenantId, MAX_OPEN_NEW_LISTINGS + 1)).filter(
    (l) => l.status !== "published" && l.baseItemId === null,
  );
  if (open.length >= MAX_OPEN_NEW_LISTINGS) {
    throw new NewListingError("too_many_drafts", `書きかけの出品が${MAX_OPEN_NEW_LISTINGS}件あります。使わないものを削除してから作ってください。`);
  }
  return createNewListing(deps.db, deps.tenantId);
}

async function editableListing(deps: Pick<NewListingDeps, "db" | "tenantId">, id: string): Promise<NewListingRow> {
  const row = await getNewListing(deps.db, deps.tenantId, id);
  if (!row) throw new NewListingError("not_found", "出品が見つかりません。");
  if (!((row.status === "draft" || row.status === "failed") && notStarted(row))) {
    throw new NewListingError("not_editable", "この出品はすでに登録が始まっているため、ここでは変更できません。商品ページで編集してください。");
  }
  return row;
}

/** What the eBay draft step will read for this listing, once it is the product. */
export function ebaySourceOfListing(listing: NewListingRow, estimateAspects: boolean): RuleSourceProduct {
  return {
    titleJa: listing.titleJa.trim(),
    descriptionJa: buildBaseDescription(listing.descriptionJa, listing.conditionKey),
    brand: null,
    material: null,
    sizeLabel: null,
    priceJpy: listing.priceJpy ?? 0,
    imageCount: listing.photos.length,
    merchantAspects: listing.ebayAspects,
    estimateAspects,
  };
}

const READY: EbayReadiness = { ok: true, fixes: [], words: [], aspects: [], categoryId: null };

/** Whether eBay can be given this listing as it is saved now, and what to ask if not. */
export async function checkListingForEbay(deps: Pick<NewListingDeps, "db" | "tenantId" | "ebayReadiness">, id: string): Promise<EbayReadiness> {
  const row = await getNewListing(deps.db, deps.tenantId, id);
  if (!row) throw new NewListingError("not_found", "出品が見つかりません。");
  if (!newListingChannels(row.target).includes("ebay") || !deps.ebayReadiness) return READY;
  return deps.ebayReadiness(row);
}

/**
 * The seller's answers to the eBay questions: English for title words (kept for the shop) and
 * eBay's required item specifics (kept on the listing, then on the product). Returns the check
 * run again, so the screen shows what is still missing.
 */
export async function answerEbayQuestions(
  deps: Pick<NewListingDeps, "db" | "tenantId" | "ebayReadiness">,
  id: string,
  body: unknown,
): Promise<EbayReadiness> {
  let listing = await editableListing(deps, id);
  if (!newListingChannels(listing.target).includes("ebay") || !deps.ebayReadiness) return READY;
  const asked = await deps.ebayReadiness(listing);
  const raw = (body && typeof body === "object" ? body : {}) as { words?: unknown; aspects?: unknown };

  const words = await saveWordTranslations(deps.db, deps.tenantId, asked.words, raw.words);
  if (!words.ok) throw new NewListingError("invalid", words.errors[0]!);

  if (raw.aspects !== undefined) {
    const specs = await requiredAspectSpecs(deps.db, asked.categoryId);
    const check = validateMerchantAspects(raw.aspects, specs);
    if (!check.ok) {
      const names = check.errors.map((e) => `「${e.split(":")[0]}」`).join("");
      throw new NewListingError("invalid", `${names}は eBay の選択肢から選ぶか、英語で短く書いてください。`);
    }
    // Only what eBay asks in this category is kept: answers for a kind of item the title no
    // longer names would otherwise go to eBay for nothing.
    const required = specs ? new Set(specs.map((a) => a.name)) : null;
    const merged = Object.entries({ ...listing.ebayAspects, ...check.aspects }).filter(([name, value]) => value !== "" && (!required || required.has(name)));
    const saved = await updateNewListing(deps.db, deps.tenantId, id, { ebayAspects: Object.fromEntries(merged) });
    if (!saved) throw new NewListingError("not_editable", "この出品はすでに登録が始まっているため、ここでは変更できません。");
    listing = saved;
  }
  return deps.ebayReadiness(listing);
}

export async function saveNewListing(deps: Pick<NewListingDeps, "db" | "tenantId">, id: string, patch: NewListingPatch): Promise<NewListingRow> {
  await editableListing(deps, id);
  const saved = await updateNewListing(deps.db, deps.tenantId, id, patch);
  if (!saved) throw new NewListingError("not_editable", "この出品は今は変更できません(出品中です)。");
  return saved;
}

/** Signed upload slots for `count` more photos of this listing (the browser uploads to them). */
export async function newListingPhotoSlots(deps: Pick<NewListingDeps, "db" | "tenantId" | "storage">, id: string, count: number): Promise<PhotoUploadSlot[]> {
  const row = await editableListing(deps, id);
  if (!Number.isInteger(count) || count < 1 || row.photos.length + count > NEW_LISTING_MAX_PHOTOS) {
    throw new NewListingError("invalid", `写真は${NEW_LISTING_MAX_PHOTOS}枚までです。`);
  }
  const paths = Array.from({ length: count }, () => newPhotoPath(deps.tenantId, id));
  return countedUploadSlots(deps, paths, (message) => new NewListingError("invalid", message));
}

/** How long the AI provider may fetch a photo through its link: the call takes seconds. */
export const PHOTO_DRAFT_LINK_SECONDS = 10 * 60;
/** What the seller may type for the AI ("わかっていること"), in characters. */
export const PHOTO_DRAFT_NOTES_MAX = 500;

/**
 * What the photo draft (写真から下書き) sends to the AI for this listing: short-lived links to
 * the listing's own saved photos, first ones first, and the seller's notes. The photos were
 * redrawn in the browser before upload (shrinkPhoto), so they hold no location or device data,
 * and the Worker never downloads them. Only a listing still editable can be drafted.
 */
export async function photoDraftInput(
  deps: Pick<NewListingDeps, "db" | "tenantId" | "storage">,
  id: string,
  rawNotes: unknown,
): Promise<PhotoAnalysisInput> {
  if (rawNotes !== undefined && rawNotes !== null && typeof rawNotes !== "string") {
    throw new NewListingError("invalid", "わかっていることは文字で入力してください。");
  }
  const notes = (rawNotes ?? "").trim();
  if (notes.length > PHOTO_DRAFT_NOTES_MAX) throw new NewListingError("invalid", `わかっていることは${PHOTO_DRAFT_NOTES_MAX}文字までです。`);
  const row = await editableListing(deps, id);
  const photos = row.photos.slice(0, PHOTO_ANALYSIS_MAX_IMAGES);
  if (photos.length === 0) throw new NewListingError("invalid", "先に写真を1枚以上追加してください。");
  const links = (await deps.storage.signedReadUrls(photos, PHOTO_DRAFT_LINK_SECONDS)).filter((u): u is string => u !== null);
  if (links.length === 0) throw new NewListingError("photos_missing", "写真のアップロードが終わっていません。少し待ってからもう一度押してください。");
  // The links come from this service's own storage, never from the request.
  const hosts = [...new Set(links.map((u) => new URL(u).hostname))];
  return { photoUrls: links, photoUrlHosts: hosts, sellerNotes: notes || null };
}

/**
 * The draft as the seller sees it. Only words for the title and description, and the
 * questions to answer: the condition and the price stay the seller's own choice, and nothing
 * is saved until the seller chooses to use it.
 */
export function photoDraftView(result: PhotoAnalysisResult) {
  const { draft } = result;
  return {
    kind: draft.kind,
    titleJa: draft.baseTitleJa,
    descriptionJa: draft.baseDescriptionJa,
    observationsJa: draft.observationsJa,
    /** Flaws the photos show, as a hint for choosing the condition (never chosen for the seller). */
    visibleFlaws: draft.condition.visibleFlaws,
    questions: draft.questions,
    /** Facts read from a label or the seller's notes; guesses are never included. */
    known: Object.fromEntries(
      Object.entries(draft.facts)
        .filter(([, f]) => f.known && f.value)
        .map(([k, f]) => [k, f.value]),
    ),
    skippedPhotos: result.skippedPhotos,
    overLimit: result.overLimit,
  };
}

/**
 * Throws away a listing not yet on BASE, photos first: once the record is gone nothing would
 * know the folder belonged to it. If the photos cannot be removed the listing stays, to retry.
 */
export async function discardListing(deps: Pick<NewListingDeps, "db" | "tenantId" | "storage">, id: string): Promise<void> {
  const row = await editableListing(deps, id);
  await deps.storage.removeFolder(photoPathPrefix(deps.tenantId, row.id));
  if ((await discardNewListing(deps.db, deps.tenantId, id)) === null) {
    throw new NewListingError("not_editable", "BASE に登録済み、または出品中のため削除できません。");
  }
}

/**
 * Why BASE refused, for the seller (no tokens or internals). For a refused entry, BASE's own
 * reason (its error_description, written for shop owners) is shown as it is.
 */
export function baseFailureMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /^BASE API error (\d{3}): ([\s\S]*)$/.exec(msg);
  const status = m?.[1];
  if (status && status.startsWith("5")) return "BASE が一時的に応答しませんでした。少し待ってからもう一度出品してください。";
  if (status === "401" || status === "403") return "BASE との接続が切れています。設定から BASE を接続し直してください。";
  if (status === "429") return "BASE への送信が多すぎるため止まりました。少し待ってから続きから出品してください。";
  if (status) {
    let reason = "";
    try {
      const body = JSON.parse(m![2]!) as { error_description?: unknown };
      if (typeof body.error_description === "string") reason = body.error_description.slice(0, 200);
    } catch {
      // not JSON
    }
    const said = reason ? `: ${reason.replace(/。$/, "")}` : `(${status})`;
    return `BASE が登録を受け付けませんでした${said}。内容を直してもう一度出品してください。`;
  }
  return "BASE への登録が途中で止まりました。もう一度出品すると続きから再開します。";
}

/**
 * Publishes the listing, or carries on publishing it. Safe to call again at any point: a
 * published listing answers "published" without doing anything.
 */
export async function publishNewListing(deps: NewListingDeps, id: string): Promise<PublishResult> {
  const { db, tenantId } = deps;
  const now = deps.now?.() ?? new Date();
  const before = await getNewListing(db, tenantId, id);
  if (!before) throw new NewListingError("not_found", "出品が見つかりません。");
  if (before.status === "published" && before.productId) {
    return { status: "published", productId: before.productId, ebay: ebayOutcome(before.target) };
  }

  if (notStarted(before)) {
    const problems = preflightNewListing(fieldsOf(before));
    if (problems.length > 0) throw new NewListingError("invalid", problems[0]!.message, problems);
    // eBay gets only a listing its rules can finish: what they need is asked here, not later.
    if (newListingChannels(before.target).includes("ebay") && deps.ebayReadiness && !(await deps.ebayReadiness(before)).ok) {
      throw new NewListingError(
        "ebay_info_needed",
        "eBay に出品するのに必要な情報が足りません。「eBay に必要な情報」に答えてから出品してください(BASE だけに出す場合は出品先を変えてください)。",
      );
    }
  }

  const claimed = await db.transaction(async (tx) => {
    await lockProductQuota(tx, tenantId);
    // A listing already started holds its slot; a new one needs a free slot (and, for BASE, a day's room).
    if (notStarted(before)) {
      const billing = await getTenantBillingStatus(tx as unknown as Database, tenantId);
      const can = billing
        ? tenantSyncCapabilities({ status: billing.status, marketplaceOffboardedAt: null, trialEndsAt: billing.trialEndsAt }).onboardNewProducts
        : false;
      if (!can) throw new NewListingError("not_allowed", "今のご契約の状態では新しい商品を登録できません。プランをご確認ください。");
      const limit = getPlanLimits(billing!.plan).maxProducts;
      const used = (await countManagedProducts(tx, tenantId)) + (await countReservedListingSlots(tx, tenantId, id));
      if (used >= limit) {
        throw new NewListingError("product_limit", `プランの商品数の上限(${limit}件)に達しています。売れた商品を整理するか、プランを変更してください。`);
      }
      const toBase = newListingChannels(before.target).includes("base");
      if (toBase && (await countBaseItemsCreatedSince(tx, tenantId, jstDayWindowStart(now))) >= BASE_DAILY_NEW_ITEMS) {
        throw new NewListingError("daily_limit", `BASE に新しく登録できるのは1日${BASE_DAILY_NEW_ITEMS}件までです。明日また出品してください。`);
      }
    }
    return claimNewListingForPublish(tx, tenantId, id, now);
  });
  if (!claimed) {
    const row = await getNewListing(db, tenantId, id);
    if (row?.status === "published" && row.productId) {
      return { status: "published", productId: row.productId, ebay: ebayOutcome(row.target) };
    }
    throw new NewListingError("busy", "この出品は今まさに登録中です。少し待ってから画面を更新してください。");
  }

  try {
    if (claimed.target === "ebay") return await runPublishEbayOnly(deps, claimed);
    // 「BASE と eBay」 goes to each site directly, unless it was started before that existed
    // (its BASE item made first, no product yet): that one finishes the way it began.
    if (claimed.target === "both" && !(claimed.baseItemId !== null && claimed.productId === null)) {
      return await runPublishBoth(deps, claimed, before.status !== "draft");
    }
    return await runPublish(deps, claimed, before.status !== "draft");
  } catch (err) {
    const waits: NewListingError["code"][] = ["base_not_connected", "base_quota", "photos_missing", "ebay_not_connected"];
    if (err instanceof NewListingError && waits.includes(err.code)) {
      // Nothing went wrong with the listing itself: it waits, unchanged, to be published again.
      await pauseNewListing(db, tenantId, id);
      throw err;
    }
    if (claimed.target === "ebay") {
      const message = err instanceof NewListingError ? err.message : ebayFailureMessage(err);
      // The product (and the photos eBay already has) stay: publishing again carries on.
      await finishNewListing(db, tenantId, id, { status: "failed", error: message });
      throw err instanceof NewListingError ? err : new NewListingError("ebay_failed", message);
    }
    const message = err instanceof NewListingError ? err.message : baseFailureMessage(err);
    await finishNewListing(db, tenantId, id, { status: "failed", error: message });
    throw err instanceof NewListingError ? err : new NewListingError("base_failed", message);
  }
}

function ebayOutcome(target: string): "drafting" | "not_requested" {
  return newListingChannels(target).includes("ebay") ? "drafting" : "not_requested";
}

/** Why eBay refused a photo, for the seller (no tokens or internals). */
export function ebayFailureMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const status = /eBay API error (\d{3})/.exec(msg)?.[1] ?? null;
  if (status === "401" || status === "403") return "eBay との接続が切れています。設定から eBay を接続し直してください。";
  if (status === "429") return "eBay への送信が多すぎるため止まりました。少し待ってから続きから出品してください。";
  if (status && status.startsWith("5")) return "eBay が一時的に応答しませんでした。少し待ってからもう一度出品してください。";
  if (status === "400") return "eBay が写真を受け付けませんでした。写真を撮り直すか、別の写真にしてください。";
  return "eBay への写真の登録が途中で止まりました。もう一度出品すると続きから再開します。";
}

/**
 * 「eBay のみ」: nothing goes to BASE. The product is made first (its home is eBay, so its
 * eBay draft is for eBay itself); each photo is then put on eBay's picture servers and the URL
 * eBay gives is recorded on the product at once; when every photo is there, the eBay draft is
 * queued (rules first, AI only for what rules cannot fill) and goes through the same review,
 * profit check and publishing as every other eBay listing. Safe to repeat at any step.
 */
async function runPublishEbayOnly(deps: NewListingDeps, listing: NewListingRow): Promise<PublishResult> {
  const { db, tenantId } = deps;
  const id = listing.id;
  const photos = listing.photos;
  let added = listing.imagesAdded;
  const pause = async (): Promise<PublishResult> => {
    await pauseNewListing(db, tenantId, id);
    return { status: "continuing", imagesAdded: added, photoCount: photos.length };
  };

  // 1. The product, with the seller's entries and the condition line the eBay rules read.
  const productId = await ensureAppProduct(deps, listing);

  // 2. Photos, one at a time: read from storage, sent to eBay, recorded by position.
  if (added < photos.length) {
    added = await sendPhotosToEbay(deps, listing, productId, added, (n) => recordNewListingProgress(db, tenantId, id, { imagesAdded: n }));
    if (added < photos.length) return pause();
  }

  // 3. The content is final: queue its eBay draft (once, whatever happens next).
  await db.transaction((tx) => finishAppEbayProduct(tx, tenantId, productId));

  // 4. eBay has its own copies: the stored photos go. A failure here is left to the cleanup.
  await dropStoredPhotos(deps, listing);
  await finishNewListing(db, tenantId, id, { status: "published" });
  return { status: "published", productId, ebay: "drafting" };
}

/** The product of a listing sent from this service (its home is here, not BASE): made once. */
async function ensureAppProduct(deps: NewListingDeps, listing: NewListingRow): Promise<string> {
  if (listing.productId) return listing.productId;
  const { db, tenantId } = deps;
  return db.transaction(async (tx) => {
    await lockProductQuota(tx, tenantId);
    const created = await insertAppEbayProduct(tx, tenantId, {
      sku: newListingAppSku(listing.id),
      title: listing.titleJa.trim(),
      descriptionJa: buildBaseDescription(listing.descriptionJa, listing.conditionKey),
      priceJpy: listing.priceJpy!,
      quantity: listing.stock,
      costJpy: listing.costJpy,
      merchantAspects: listing.ebayAspects,
    });
    await recordNewListingProgress(tx, tenantId, listing.id, { productId: created });
    return created;
  });
}

/** Puts the listing's photos on eBay from number `from` on, each recorded on the product at once. */
async function sendPhotosToEbay(
  deps: NewListingDeps,
  listing: NewListingRow,
  productId: string,
  from: number,
  onEach: (added: number) => Promise<void>,
): Promise<number> {
  const { db, tenantId } = deps;
  const photos = listing.photos;
  let added = from;
  await deps.withEbay(async (ebay) => {
    while (added < photos.length && deps.canCall(2)) {
      const bytes = await deps.storage.download(photos[added]!);
      if (!bytes) throw new NewListingError("photos_missing", "アップロードが終わっていない写真があります。写真を選び直してから出品してください。");
      const url = await ebay.uploadImage(bytes, "image/jpeg", `${added + 1}.jpg`);
      await setAppProductImage(db, tenantId, productId, added, url);
      added += 1;
      await onEach(added);
    }
  });
  return added;
}

/** Every site has its own copies: the stored photos go. A failure is left to the daily cleanup. */
async function dropStoredPhotos(deps: NewListingDeps, listing: NewListingRow): Promise<void> {
  let photosLeft = listing.photos;
  if (deps.canCall(1)) {
    try {
      await deps.storage.removeFolder(photoPathPrefix(deps.tenantId, listing.id));
      photosLeft = [];
    } catch {
      // listListingPhotoCleanup picks up published listings that still have photos.
    }
  }
  await recordNewListingProgress(deps.db, deps.tenantId, listing.id, { photos: photosLeft });
}

/** Codes that mean "not now" (a connection or a quota), not "this went wrong". */
const WAIT_CODES: ReadonlyArray<NewListingError["code"]> = ["base_not_connected", "base_quota", "ebay_not_connected"];

/** Runs one site's part; its failure is that site's alone, never the other's. */
async function channelStep(step: () => Promise<ChannelProgress>, explain: (err: unknown) => string): Promise<ChannelProgress> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof NewListingError) return { state: WAIT_CODES.includes(err.code) ? "waiting" : "failed", message: err.message };
    return { state: "failed", message: explain(err) };
  }
}

/**
 * 「BASE と eBay」, sent to each site directly (the 2026-12-20 direction: new listings do not go
 * through BASE). The product is made here first (its home is this service). Then two parts run
 * side by side and never wait on each other:
 * - eBay: each photo goes to eBay's picture servers (Media API), then the eBay draft is queued
 *   and goes through the usual review, profit check and publishing;
 * - BASE: the item is made hidden, its photos added, then -- under the stock lock -- given the
 *   current stock, shown, and recorded as the product's BASE listing (so sales on either site
 *   reach the other from then on).
 * A part that fails or waits (not connected, quota) leaves the other's result in place; the
 * listing stays open and publishing again redoes only what is missing. The stored photos are
 * kept until both sites have theirs.
 */
async function runPublishBoth(deps: NewListingDeps, listing: NewListingRow, mayAlreadyExist: boolean): Promise<PublishResult> {
  const { db, tenantId } = deps;
  const id = listing.id;
  const photos = listing.photos;
  const productId = await ensureAppProduct(deps, listing);

  const [product] = await db
    .select({ images: productMaster.images })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  let ebayAdded = product?.images.length ?? 0;
  let baseAdded = listing.imagesAdded;

  const ebayStep = async (): Promise<ChannelProgress> => {
    if (ebayAdded < photos.length) {
      ebayAdded = await sendPhotosToEbay(deps, listing, productId, ebayAdded, async () => undefined);
      if (ebayAdded < photos.length) return { state: "continuing" };
    }
    await db.transaction((tx) => finishAppEbayProduct(tx, tenantId, productId));
    return { state: "done" };
  };

  const baseStep = async (): Promise<ChannelProgress> => {
    const [onBase] = await db
      .select({ status: channelListings.status })
      .from(channelListings)
      .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "base")))
      .limit(1);
    if (onBase?.status === "published") return { state: "done" };

    let urls: Array<string | null> = [];
    if (baseAdded < photos.length) {
      if (!deps.canCall(1)) return { state: "continuing" };
      urls = await deps.storage.signedReadUrls(photos);
      if (urls.slice(baseAdded).some((u) => u === null)) {
        throw new NewListingError("photos_missing", "アップロードが終わっていない写真があります。写真を選び直してから出品してください。");
      }
    }

    let itemId = listing.baseItemId;
    if (itemId === null) {
      if (!deps.canCall(2)) return { state: "continuing" };
      const identifier = newListingIdentifier(id);
      const template = listing.useTemplate ? pickTemplate(await listListingTemplates(db, tenantId, "base"), null)?.body : null;
      const detail = appendBaseTemplate(buildBaseDescription(listing.descriptionJa, listing.conditionKey), template);
      itemId = await deps.withBase(async (shop) => {
        // An earlier attempt may have created it and lost the answer: never create it twice.
        if (mayAlreadyExist) {
          const found = await shop.findItemIdByIdentifier(identifier);
          if (found) return found;
        }
        // Hidden, so its stock is set again when it is shown (a sale on eBay may come first).
        return shop.addItem({ title: listing.titleJa.trim(), detail, price: listing.priceJpy!, stock: listing.stock, identifier, visible: 0 });
      });
      await recordNewListingProgress(db, tenantId, id, { baseItemId: itemId });
    }

    const item = itemId;
    if (baseAdded < photos.length) {
      await deps.withBase(async (shop) => {
        while (baseAdded < photos.length && deps.canCall(1)) {
          await shop.addImage(item, baseAdded + 1, urls[baseAdded]!);
          baseAdded += 1;
          await recordNewListingProgress(db, tenantId, id, { imagesAdded: baseAdded });
        }
      });
      if (baseAdded < photos.length) return { state: "continuing" };
    }

    if (!deps.canCall(1)) return { state: "continuing" };
    await deps.withBase((shop) => publishAppProductOnBase(db, tenantId, productId, item, (quantity) => shop.showItem(item, quantity)));
    return { state: "done" };
  };

  const [ebay, base] = await Promise.all([channelStep(ebayStep, ebayFailureMessage), channelStep(baseStep, baseFailureMessage)]);
  if (base.state === "failed" || base.state === "waiting") await recordAppProductBaseFailure(db, tenantId, productId, base.message ?? null, base.state);

  if (ebay.state === "done" && base.state === "done") {
    await dropStoredPhotos(deps, listing);
    await finishNewListing(db, tenantId, id, { status: "published" });
    return { status: "published", productId, ebay: "drafting" };
  }
  if (ebay.state === "continuing" || base.state === "continuing") {
    // Out of this request's allowance: carry on next time (a failed part is tried again then too).
    await pauseNewListing(db, tenantId, id);
    return { status: "continuing", imagesAdded: ebayAdded + baseAdded, photoCount: photos.length * 2 };
  }
  const reasons = [
    base.state !== "done" ? `BASE: ${base.message ?? "止まりました。"}` : null,
    ebay.state !== "done" ? `eBay: ${ebay.message ?? "止まりました。"}` : null,
  ].filter((r): r is string => r !== null);
  await finishNewListing(db, tenantId, id, { status: "failed", error: reasons.join(" / ") });
  return { status: "partial", productId, base, ebay };
}

async function runPublish(deps: NewListingDeps, listing: NewListingRow, mayAlreadyExist: boolean): Promise<PublishResult> {
  const { db, tenantId } = deps;
  const id = listing.id;
  const photos = listing.photos;
  let baseItemId = listing.baseItemId;
  let imagesAdded = listing.imagesAdded;

  const pause = async (): Promise<PublishResult> => {
    await pauseNewListing(db, tenantId, id);
    return { status: "continuing", imagesAdded, photoCount: photos.length };
  };

  // 1. Signed links for BASE to fetch the photos from. Checked before the item is created, so a
  //    photo whose upload never finished stops the listing before anything reaches BASE.
  let urls: Array<string | null> = [];
  if (imagesAdded < photos.length) {
    if (!deps.canCall(1)) return pause();
    urls = await deps.storage.signedReadUrls(photos);
    if (urls.slice(imagesAdded).some((u) => u === null)) {
      throw new NewListingError("photos_missing", "アップロードが終わっていない写真があります。写真を選び直してから出品してください。");
    }
  }

  // 2. The BASE item, hidden until its photos are on it.
  if (baseItemId === null) {
    if (!deps.canCall(2)) return pause();
    const identifier = newListingIdentifier(id);
    // The shop's BASE template (専用テンプレート), read now so the text sent is the latest saved.
    const template = listing.useTemplate ? pickTemplate(await listListingTemplates(db, tenantId, "base"), null)?.body : null;
    const detail = appendBaseTemplate(buildBaseDescription(listing.descriptionJa, listing.conditionKey), template);
    baseItemId = await deps.withBase(async (shop) => {
      // An earlier attempt may have created it and lost the answer: never create it twice.
      if (mayAlreadyExist) {
        const found = await shop.findItemIdByIdentifier(identifier);
        if (found) return found;
      }
      return shop.addItem({
        title: listing.titleJa.trim(),
        detail,
        price: listing.priceJpy!,
        stock: listing.stock,
        identifier,
        visible: 0,
      });
    });
    await recordNewListingProgress(db, tenantId, id, { baseItemId });
  }

  // 3. Photos, one at a time, each recorded as soon as BASE has it.
  if (imagesAdded < photos.length) {
    const itemId = baseItemId;
    await deps.withBase(async (shop) => {
      while (imagesAdded < photos.length && deps.canCall(1)) {
        await shop.addImage(itemId, imagesAdded + 1, urls[imagesAdded]!);
        imagesAdded += 1;
        await recordNewListingProgress(db, tenantId, id, { imagesAdded });
      }
    });
    if (imagesAdded < photos.length) return pause();
  }

  // 4. Show the item, and read it back as BASE now has it (its own photo URLs).
  if (!deps.canCall(2)) return pause();
  const itemId = baseItemId;
  const item = await deps.withBase(async (shop) => {
    await shop.showItem(itemId);
    return shop.getItem(itemId);
  });
  if (!item) throw new NewListingError("base_failed", "BASE に登録した商品が見つかりませんでした。BASE の管理画面をご確認ください。");

  // 5. The product, with the eBay draft queued now when the seller wants eBay too.
  // Without eBay connected the draft is only recorded (product-fetch sends it out once eBay is).
  const ebayDraft = newListingChannels(listing.target).includes("ebay");
  const ebayNow = ebayDraft && (await deps.ebayConnected());
  let productId = listing.productId;
  if (!productId) {
    productId = await db.transaction(async (tx) => {
      await lockProductQuota(tx, tenantId);
      const created = await insertImportedBaseProduct(tx, tenantId, item, { ebayDraft, queueNow: ebayNow, costJpy: listing.costJpy });
      await recordNewListingProgress(tx, tenantId, id, { productId: created });
      return created;
    });
  }

  // 6. BASE keeps its own copies: the stored photos go. A failure here is left to the cleanup.
  let photosLeft = photos;
  if (deps.canCall(1)) {
    try {
      await deps.storage.removeFolder(photoPathPrefix(tenantId, id));
      photosLeft = [];
    } catch {
      // listListingPhotoCleanup picks up published listings that still have photos.
    }
  }
  await recordNewListingProgress(db, tenantId, id, { photos: photosLeft });
  await finishNewListing(db, tenantId, id, { status: "published" });
  return { status: "published", productId, ebay: !ebayDraft ? "not_requested" : ebayNow ? "drafting" : "waiting_for_ebay" };
}
