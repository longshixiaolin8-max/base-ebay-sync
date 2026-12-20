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
  newListingIdentifier,
  preflightNewListing,
  type PreflightProblem,
} from "@ai-ec/core";
import {
  claimNewListingForPublish,
  countBaseItemsCreatedSince,
  countManagedProducts,
  countReservedListingSlots,
  createNewListing,
  discardNewListing,
  finishNewListing,
  getNewListing,
  getTenantBillingStatus,
  insertImportedBaseProduct,
  listListingTemplates,
  listNewListings,
  lockProductQuota,
  type NewListingPatch,
  type NewListingRow,
  pauseNewListing,
  recordNewListingProgress,
  tenantSyncCapabilities,
  updateNewListing,
  type Database,
} from "@ai-ec/db";
import { PHOTO_ANALYSIS_MAX_IMAGES, type PhotoAnalysisInput, type PhotoAnalysisResult } from "@ai-ec/ai";
import { newPhotoPath, ownsPhotoPath, photoPathPrefix, type PhotoStorage, type PhotoUploadSlot } from "@ai-ec/lambda-shared";

/** The tenant's BASE shop, already authorized. */
export interface BaseShop {
  addItem(fields: { title: string; detail: string; price: number; stock: number; identifier: string; visible: 0 | 1 }): Promise<string>;
  addImage(itemId: string, imageNo: number, imageUrl: string): Promise<void>;
  showItem(itemId: string): Promise<void>;
  findItemIdByIdentifier(identifier: string): Promise<string | null>;
  getItem(itemId: string): Promise<ExternalProduct | null>;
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
  /** True while this request may still make `n` more outside calls. */
  canCall(n: number): boolean;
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
      | "base_failed",
    message: string,
    readonly problems: PreflightProblem[] = [],
  ) {
    super(message);
    this.name = "NewListingError";
  }
}

export type PublishResult =
  | { status: "published"; productId: string; ebay: "drafting" | "not_requested" }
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
    editable: (row.status === "draft" || row.status === "failed") && row.baseItemId === null,
    problems: preflightNewListing(fieldsOf(row)),
    updatedAt: row.updatedAt,
  };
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
  if (!((row.status === "draft" || row.status === "failed") && row.baseItemId === null)) {
    throw new NewListingError("not_editable", "この出品はすでに BASE に登録されたため、ここでは変更できません。商品ページで編集してください。");
  }
  return row;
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
  return deps.storage.createUploadSlots(paths);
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
    return { status: "published", productId: before.productId, ebay: before.target === "both" ? "drafting" : "not_requested" };
  }

  if (before.baseItemId === null) {
    const problems = preflightNewListing(fieldsOf(before));
    if (problems.length > 0) throw new NewListingError("invalid", problems[0]!.message, problems);
  }

  const claimed = await db.transaction(async (tx) => {
    await lockProductQuota(tx, tenantId);
    // A listing already on BASE holds its slot; a new one needs a free slot and a day's room.
    if (before.baseItemId === null) {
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
      if ((await countBaseItemsCreatedSince(tx, tenantId, jstDayWindowStart(now))) >= BASE_DAILY_NEW_ITEMS) {
        throw new NewListingError("daily_limit", `BASE に新しく登録できるのは1日${BASE_DAILY_NEW_ITEMS}件までです。明日また出品してください。`);
      }
    }
    return claimNewListingForPublish(tx, tenantId, id, now);
  });
  if (!claimed) {
    const row = await getNewListing(db, tenantId, id);
    if (row?.status === "published" && row.productId) {
      return { status: "published", productId: row.productId, ebay: row.target === "both" ? "drafting" : "not_requested" };
    }
    throw new NewListingError("busy", "この出品は今まさに登録中です。少し待ってから画面を更新してください。");
  }

  try {
    return await runPublish(deps, claimed, before.status !== "draft");
  } catch (err) {
    if (err instanceof NewListingError && (err.code === "base_not_connected" || err.code === "base_quota" || err.code === "photos_missing")) {
      // Nothing went wrong with the listing itself: it waits, unchanged, to be published again.
      await pauseNewListing(db, tenantId, id);
      throw err;
    }
    const message = err instanceof NewListingError ? err.message : baseFailureMessage(err);
    await finishNewListing(db, tenantId, id, { status: "failed", error: message });
    throw err instanceof NewListingError ? err : new NewListingError("base_failed", message);
  }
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
  const ebayDraft = listing.target === "both";
  let productId = listing.productId;
  if (!productId) {
    productId = await db.transaction(async (tx) => {
      await lockProductQuota(tx, tenantId);
      const created = await insertImportedBaseProduct(tx, tenantId, item, { ebayDraft, queueNow: true, costJpy: listing.costJpy });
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
  return { status: "published", productId, ebay: ebayDraft ? "drafting" : "not_requested" };
}
