import { EbayApiError, EbayPartialUpdateRolledBackError, ListingFeeTooHighError, type EbayAdapter } from "@ai-ec/adapter-ebay";
import {
  applyStandardAspectFallbacks,
  mergeMerchantAspects,
  buildIdempotencyKey,
  computeDynamicPrice,
  DEFAULT_SHIPPING_USD,
  type DraftFreshness,
  draftFreshness,
  draftPriceCents,
  DEFAULT_TARGET_MARGIN_RATIO,
  EBAY_MIN_IMAGE_LONG_SIDE_PX,
  ebayImagePlan,
  type EbayImagePlan,
  type ImageSizeMap,
  type ConditionCheck,
  findMissingRequiredAspects,
  finalSafetyCheckForNewListing,
  finalSafetyCheckForUpdate,
  getPlanLimits,
  EBAY_INSERTION_FEE_USD_CENTS,
  guardPrice,
  listingFeeHoldMessage,
  PRICE_HOLD_LABELS,
  PRICE_HOLD_MESSAGE_PREFIX,
  type PriceHoldReason,
  withIdempotency,
  withoutKeywordLinesHtml,
  appendEbayTemplate,
  pickTemplate,
} from "@ai-ec/core";
import {
  aiListingDraft,
  calculateChannelAvailableQuantity,
  channelListings,
  computeDynamicSafetyStock,
  computeSyncConfidence,
  detectInventoryAnomaly,
  englishRewriteState,
  priceSwingToAsk,
  getOrderById,
  getPricingDefaults,
  getProductChange,
  getProfitPolicy,
  getSyncJobByIdempotencyKey,
  loadGuardProduct,
  getTenantBillingStatus,
  inventoryMaster,
  isChannelIsolated,
  markEbayTrackingSynced,
  markSyncJobCompleted,
  markSyncJobFailed,
  resolveTrackingErrors,
  approvedContentKey,
  CHANGED_AFTER_APPROVAL,
  REWRITING_AFTER_APPROVAL,
  SOLD_OUT_AT_SCHEDULE,
  PLAN_STOPPED_AT_SCHEDULE,
  effectiveBillingStatus,
  predictStockoutRisk,
  PREEMPTIVE_STOCKOUT_BUFFER,
  productMaster,
  releaseMonthlyEbaySyncReservation,
  tryReserveMonthlyEbaySync,
  settleChangeTarget,
  statusAfterFailedSend,
  listListingTemplates,
  getEbayListingSetup,
} from "@ai-ec/db";
import {
  BASE_ITEM_HOLD_MESSAGES,
  type BaseItemHold,
  checkBaseItemForEbay,
  HIDDEN_ON_BASE_MESSAGE,
  claimJobs,
  completeJob,
  createEbayAdapter,
  deferJob,
  enqueue,
  failJob,
  fetchFxRate,
  getAppCredentials,
  getFxQuote,
  getDb,
  getIdempotencyStore,
  getQueueUrls,
  getValidAccessToken,
  checkConditionForCategory,
  hasSubrequestBudget,
  listConnectedAccountIds,
  measureImageSize,
  recordAuditLog,
  refreshEbayBuyerShipping,
  recordRepeatedSyncError,
  recordSyncError,
  resolveProductSyncErrors,
  type EbayAppCredentials,
} from "@ai-ec/lambda-shared";
import { isSellersOwnListing, sellersOwnParts } from "./linked-listing.js";
import { isNonRetryableEbaySellerSetupError } from "./retry-policy.js";
import { ne, desc, eq, and, notInArray } from "drizzle-orm";

/**
 * V2 専用テンプレート: the draft's description with the shop's English template (for this
 * eBay category, else its general one) at the end. Added only on the way to eBay, so the
 * draft the seller reviews stays the item's own text; read on every send, so a template
 * changed since reaches the listing at its next update.
 */
async function withShopTemplate(db: ReturnType<typeof getDb>, tenantId: string, descriptionHtml: string, ebayCategoryId: string | undefined): Promise<string> {
  let templates: Awaited<ReturnType<typeof listListingTemplates>>;
  try {
    templates = await listListingTemplates(db, tenantId, "ebay");
  } catch (err) {
    // Code deployed before its migration (0040) must not stop every eBay listing: with no
    // templates table there are no templates. Any other error is a real one.
    if (!isMissingTable(err)) throw err;
    templates = [];
  }
  const template = pickTemplate(templates, ebayCategoryId);
  return template ? appendEbayTemplate(descriptionHtml, template.body) : descriptionHtml;
}

/** Postgres "undefined_table", whether thrown directly or wrapped by the query builder. */
export function isMissingTable(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 3; e = (e as { cause?: unknown }).cause, depth++) {
    if ((e as { code?: unknown }).code === "42P01") return true;
  }
  return false;
}

// Mirrors the old SQS event source's batchSize (5) -- see infra/lib/lambda-stack.ts.
const BATCH_SIZE = 5;

/** Fetches a publish or update still makes after measuring photos (eBay token, aspects,
 *  inventory item, offer, listing fee, publish, FX), kept free so measuring never starves the sync. */
const EBAY_CALLS_AFTER_MEASURING = 13;
/** A sync waiting for budget to measure photos is retried this much later. */
const IMAGE_MEASURE_RETRY_MS = 60_000;

/** Not enough of this invocation's fetch budget left to measure the photos: try next tick. */
export class ImageMeasureDeferredError extends Error {
  constructor(readonly count: number) {
    super(`deferred: ${count} photo(s) to measure need more of this invocation's fetch budget`);
    this.name = "ImageMeasureDeferredError";
  }
}

/** Every photo is too small for eBay: a new listing waits for the merchant (not retried). */
export class NoUsableImagesError extends Error {
  constructor(readonly plan: EbayImagePlan) {
    super(noUsableImagesMessage(plan));
    this.name = "NoUsableImagesError";
  }
}

/** BASE's API limit is spent, so the item cannot be checked now: tried again after the hour. */
export class BaseCheckDeferredError extends Error {
  constructor() {
    super("deferred: BASE API quota spent before the item could be checked");
    this.name = "BaseCheckDeferredError";
  }
}
const BASE_CHECK_RETRY_MS = 60 * 60_000;

/** The BASE item cannot be listed on eBay as it is (see checkBaseItemForEbay): not retried. */
export class BaseItemHoldError extends Error {
  constructor(readonly reason: BaseItemHold) {
    super(BASE_ITEM_HOLD_MESSAGES[reason]);
    this.name = "BaseItemHoldError";
  }
}

/** 非公開 on BASE, and auto-publish wants to list it: the seller decides (decision 212). */
export class HiddenOnBaseError extends Error {
  constructor() {
    super(HIDDEN_ON_BASE_MESSAGE);
    this.name = "HiddenOnBaseError";
  }
}

/** eBay does not take this condition in the listing's category: waits for the merchant. */
export class ConditionNotAllowedError extends Error {
  constructor(readonly check: Exclude<ConditionCheck, { status: "ok" }>) {
    super(
      check.status === "needs_details"
        ? "このカテゴリ（トレーディングカードなど）では、eBay がカードの状態の細かい項目を必ず求めます。このアプリからはまだ送れないため、eBay への出品を止めました。"
        : "選んでいる「商品の状態」は、eBay のこのカテゴリでは使えません。下書きの「商品の状態」を選び直してから、もう一度承認してください。",
    );
    this.name = "ConditionNotAllowedError";
  }
}

/** The shop has not finished choosing its ship-from place and policies: waits for the merchant. */
export class ListingSetupMissingError extends Error {
  constructor() {
    super("eBay に出すための「発送元の住所」か「送料・返品・支払いの設定」が、まだ決まっていません。「BASE・eBayの接続」で設定してから、もう一度承認してください。");
    this.name = "ListingSetupMissingError";
  }
}

async function enforceBaseItemListable(db: ReturnType<typeof getDb>, tenantId: string, sku: string, auto: boolean): Promise<void> {
  let result: Awaited<ReturnType<typeof checkBaseItemForEbay>>;
  try {
    result = await checkBaseItemForEbay(db, tenantId, sku);
  } catch (err) {
    // Without BASE's own error text: it is recorded as this product's eBay failure, and a BASE
    // status code in it would count as eBay being unreliable (computeSyncConfidence).
    console.error("base item check failed", { tenantId, sku, error: err instanceof Error ? err.message.slice(0, 300) : String(err) });
    throw new Error("BASE の商品を確認できなかったため、eBay への出品を止めました。自動でもう一度試します。");
  }
  if (result === "quota") throw new BaseCheckDeferredError();
  if (result === "hidden") {
    if (auto) throw new HiddenOnBaseError();
    return;
  }
  if (result !== "ok") throw new BaseItemHoldError(result);
}

export function noUsableImagesMessage(plan: EbayImagePlan): string {
  return (
    `eBayに載せられる写真がありません。写真${plan.tooSmall.length}枚がすべて小さすぎます` +
    `(eBayは長い辺${EBAY_MIN_IMAGE_LONG_SIDE_PX}ピクセル以上が必要)。商品のページで大きい写真(推奨1280×1280)を足してから、もう一度承認してください。`
  );
}

/**
 * The photos to send to eBay (ebayImagePlan): every BASE photo except those measured under
 * eBay's 500px minimum. Photos not measured yet are measured once (one small fetch each, see
 * measureImageSize) and their sizes saved on the product, so a stock or price update sends
 * the same photos without fetching any. Unreadable photos are sent; eBay decides.
 */
export async function resolveEbayImages(
  db: ReturnType<typeof getDb>,
  product: { id: string; tenantId: string; images: string[]; imageSizes: ImageSizeMap | null },
  measure: (url: string) => Promise<{ width: number; height: number } | null> = (url) => measureImageSize(url),
): Promise<EbayImagePlan> {
  const sizes: ImageSizeMap = { ...(product.imageSizes ?? {}) };
  const missing = [...new Set(product.images.filter((url) => !(url in sizes)))];
  if (missing.length > 0) {
    if (!hasSubrequestBudget(missing.length + EBAY_CALLS_AFTER_MEASURING)) throw new ImageMeasureDeferredError(missing.length);
    const measured = await Promise.all(missing.map((url) => measure(url)));
    missing.forEach((url, i) => {
      const size = measured[i];
      sizes[url] = size ? [size.width, size.height] : null;
    });
    // Only the current photos: sizes of photos removed in BASE are dropped.
    const current: ImageSizeMap = Object.fromEntries(product.images.map((url) => [url, sizes[url] ?? null]));
    await db
      .update(productMaster)
      .set({ imageSizes: current })
      .where(and(eq(productMaster.tenantId, product.tenantId), eq(productMaster.id, product.id)));
  }
  return ebayImagePlan(product.images, sizes);
}

/** A live listing whose BASE price changed so much that eBay's price waits for the seller. */
const PRICE_SWING_HOLD = "price_swing_hold";

/** Failures a successful send to eBay proves over, for this product. */
export const RESOLVED_BY_UPDATE = [
  "ebay_images_too_small",
  "ebay_sync_quota_exceeded",
  "ebay_seller_setup_required",
  "ebay_publish_failed",
  "ebay_update_failed",
] as const;
export const RESOLVED_BY_PUBLISH = [...RESOLVED_BY_UPDATE, "auto_publish_failed", "price_guard_hold", "base_item_hold", "ebay_condition_not_allowed", "ebay_listing_setup_missing", "ebay_listing_fee_hold", "ebay_listing_ended", PRICE_SWING_HOLD] as const;

interface EbaySyncMessage {
  type: "ebay_publish" | "ebay_update" | "ebay_tracking_upload";
  tenantId: string;
  productId: string;
  /** Set only for ebay_tracking_upload -- see admin-api's SHIPPED-transition route, the only
   *  place that ever creates this job type. */
  orderId?: string;
  /** V2 一元管理: an ebay_update sending one edit made in the admin screen. Its outcome is
   *  recorded on that edit's eBay target. */
  changeId?: string;
  /** ebay_publish: what was approved (approvedContentKey). Absent on jobs queued before it existed. */
  approvedContent?: string;
  /** ebay_publish: the listing fee the seller was shown and approved (listingFeeAskedAbout). */
  acceptedFeeUsdCents?: number;
  /** ebay_publish: sent by auto-publish; nobody approved this product by hand. */
  auto?: boolean;
  /** ebay_publish: the time the seller chose (schedulePublish). Absent when approved for now. */
  scheduledFor?: string;
}

/**
 * The replay guard of an ebay_update: one job is sent once (decision 176). An update sends what
 * the product is now, so another job is never "the same one again", even when the text, price
 * and stock are what they were at an earlier update: the seller put the price back, or a
 * listing paused for a loss goes on sale again. A key made from that content skipped those,
 * and a finished key is kept for good.
 */
function ebayUpdateKey(tenantId: string, productId: string, jobId: string): string {
  return buildIdempotencyKey(tenantId, ["ebay_update", productId, `job:${jobId}`]);
}

/**
 * V15 profit guard: a publish whose price cannot be proven profitable (profit settings, FX,
 * cost or shipping unknown). Not a failure to retry: the listing waits for the merchant.
 */
export class PriceGuardHoldError extends Error {
  constructor(readonly reasons: PriceHoldReason[]) {
    super(`price held by the profit guard: ${reasons.join(", ")}`);
    this.name = "PriceGuardHoldError";
  }
}

type ListingRow = typeof channelListings.$inferSelect;
type DraftRow = typeof aiListingDraft.$inferSelect;
type ProductRow = typeof productMaster.$inferSelect;

/**
 * The USD price to send, in dollars, or undefined to leave eBay's price as it is.
 *
 * Without a profit policy: the earlier behaviour (draft price, else the dynamic formula).
 * With one (V15): the formula decides. The candidate is, in order, an automatic reprice made
 * for the current BASE price, a price the merchant set by hand, then -- for a live listing
 * whose BASE price did not move -- the price already on eBay. No candidate = the target
 * price. The guard raises anything below the profit floor to the floor. An AI-suggested price
 * is never used. When the guard cannot decide, a publish is held (PriceGuardHoldError) and an
 * update keeps eBay's current price while still syncing stock and content.
 */
async function resolvePriceUsd(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  mode: "publish" | "update",
  product: ProductRow,
  draft: DraftRow | undefined,
  freshness: Exclude<DraftFreshness, "stale"> | "stale",
  listing: ListingRow | undefined,
): Promise<{ priceUsd: number | undefined; guarded: boolean }> {
  const policy = await getProfitPolicy(db, tenantId);
  if (!policy) {
    if (mode === "publish") {
      const fromDraft = draft && freshness !== "stale" ? draftPriceCents(draft, product) : null;
      return { priceUsd: fromDraft !== null ? fromDraft / 100 : (await computeFallbackPriceUsd(db, tenantId, product)), guarded: false };
    }
    const priceMoved = listing?.lastSyncedPriceJpy != null && listing.lastSyncedPriceJpy !== product.priceJpy;
    const fromDraft = draft && freshness !== "stale" ? draftPriceCents(draft, product) : null;
    return { priceUsd: fromDraft !== null ? fromDraft / 100 : (priceMoved ? await computeFallbackPriceUsd(db, tenantId, product) : undefined), guarded: false };
  }

  const priceMoved = listing?.lastSyncedPriceJpy != null && listing.lastSyncedPriceJpy !== product.priceJpy;
  let candidateCents: number | null = null;
  if (listing?.repricedUsdCents != null && listing.repricedForPriceJpy === product.priceJpy) {
    candidateCents = listing.repricedUsdCents;
  } else if (draft?.priceSetBy === "merchant" && draft.suggestedPriceUsd && freshness !== "stale") {
    candidateCents = draftPriceCents(draft, product);
  } else if (mode === "update" && !priceMoved) {
    // Nothing decided a new price: keep eBay's (the guard still lifts it to the floor).
    if (listing?.lastSyncedPriceUsdCents == null) return { priceUsd: undefined, guarded: true };
    candidateCents = listing.lastSyncedPriceUsdCents;
  }

  const guardProduct = await loadGuardProduct(db, tenantId, product);
  const guarded = guardPrice(policy, guardProduct, await getFxQuote(db), candidateCents);
  if (!guarded.ok) {
    if (mode === "publish") throw new PriceGuardHoldError(guarded.reasons);
    await recordSyncError(db, {
      tenantId,
      channel: "ebay",
      productId: product.id,
      errorCode: "price_guard_hold",
      errorMessage: priceHoldMessage(guarded.reasons),
      payload: { reasons: guarded.reasons },
    });
    return { priceUsd: undefined, guarded: true };
  }
  if (guarded.adjusted === "raised_to_floor") {
    await recordAuditLog(db, {
      tenantId,
      actor: "system:ebay-sync-worker",
      action: "price_raised_to_profit_floor",
      entityType: "product",
      entityId: product.id,
      before: { priceUsdCents: candidateCents },
      after: { priceUsdCents: guarded.priceUsdCents, floorUsdCents: guarded.bands.floorUsdCents, profitJpy: guarded.atPrice.profitJpy },
    });
  }
  return { priceUsd: guarded.priceUsdCents / 100, guarded: true };
}

/** Japanese, merchant-facing reason for a held price. */
export function priceHoldMessage(reasons: PriceHoldReason[]): string {
  return `${PRICE_HOLD_MESSAGE_PREFIX}: ${reasons.map((r) => PRICE_HOLD_LABELS[r]).join("、")}。「プラン・各種設定」の「価格設定」で入れてから、もう一度承認すると出品できます。`;
}

const USD_PER_JPY_FALLBACK = 0.0067; // last-resort rate if the real FX API call itself fails

/**
 * Item #4 of the third hardening round ("価格の動的整合 -- 為替、eBay手数料、送料、
 * 利益率を加味して販売価格を自動決定"). Used only when the AI draft has no
 * suggestedPriceUsd of its own -- fetches a real, live FX rate (falling back to the static
 * rate only if that call itself fails, never blocking the sync over it) and runs it through
 * computeDynamicPrice with this product's own shipping-cost/margin overrides, else what the
 * shop saved for all its products, else the platform defaults.
 */
async function computeFallbackPriceUsd(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  product: { priceJpy: number; shippingCostUsdCents: number | null; targetMarginBasisPoints: number | null },
): Promise<number> {
  let fxRateUsdPerJpy = USD_PER_JPY_FALLBACK;
  try {
    fxRateUsdPerJpy = (await fetchFxRate()).fxRateUsdPerJpy;
  } catch {
    // Real FX API unreachable -- the static rate above is the documented last resort.
  }
  const shop = await getPricingDefaults(db, tenantId);
  const shippingUsd =
    product.shippingCostUsdCents !== null
      ? product.shippingCostUsdCents / 100
      : shop.intlShippingJpy !== null
        ? shop.intlShippingJpy * fxRateUsdPerJpy
        : DEFAULT_SHIPPING_USD;
  const markupBps = product.targetMarginBasisPoints ?? shop.markupBps;
  const targetMarginRatio = markupBps !== null ? markupBps / 10000 : DEFAULT_TARGET_MARGIN_RATIO;
  return computeDynamicPrice({ costJpy: product.priceJpy, fxRateUsdPerJpy, shippingUsd, targetMarginRatio }).recommendedPriceUsd;
}

/**
 * Below this eBay sync-confidence score (see computeSyncConfidence), new publishes are
 * paused -- item #4 of the hardening list ("信頼度が低い時だけ出品数を制限"). Existing
 * listings still get their price/quantity/condition updates either way: pausing those too
 * would let real drift (a sellout, a price change) go unreflected while eBay is already
 * unreliable, making things worse rather than safer.
 */
const SYNC_CONFIDENCE_PUBLISH_THRESHOLD = 40;
/**
 * Confirmed live: with computeSyncConfidence's score = successCount / (successCount +
 * failureCount), a single genuine eBay 500 (no successful eBay sync yet in the trailing
 * window to offset it) computes as 0/100 by itself -- gating on score alone then paused
 * *every* new publish for the full 24h window, with no way to self-heal, since a blocked
 * attempt never reaches eBay to ever produce the counterbalancing success. Requiring this
 * many *genuine* channel-API failures (not just a low score) before actually pausing
 * matches shouldThrottleChannel's own "3+ looks like real trouble, not one-off noise"
 * threshold (rate-control.ts) -- the same reasoning applies here: one transient 500 is
 * noise, not evidence the whole channel is unreliable.
 */
const MIN_FAILURES_TO_PAUSE_PUBLISHING = 3;

/**
 * Commercial-launch quota enforcement: thrown when a tenant has used up this calendar
 * month's plan-limited eBay publish+update calls. Not retryable until next month -- the
 * SQS handler's catch block below recognizes this by name and doesn't push it to
 * batchItemFailures, matching ai-generate-worker's own AiQuotaExceededError handling.
 */
class EbaySyncQuotaExceededError extends Error {
  /** A live listing's stock still went out: only the other changes were left. */
  stockSent = false;
  constructor(readonly limit: number) {
    super(`Tenant has reached its plan's monthly eBay sync limit (${limit})`);
    this.name = "EbaySyncQuotaExceededError";
  }
}

/**
 * What was true when the seller approved may not be days later: their plan may have ended (the
 * approval itself would be refused then), or the last one was sold on BASE. The reason, or null.
 */
async function scheduleMissed(db: ReturnType<typeof getDb>, tenantId: string, productId: string): Promise<string | null> {
  const billing = await getTenantBillingStatus(db, tenantId);
  const status = billing ? effectiveBillingStatus(billing) : "unknown";
  if (status !== "active" && status !== "trialing") return PLAN_STOPPED_AT_SCHEDULE;
  const [stock] = await db.select({ quantity: inventoryMaster.quantity }).from(inventoryMaster).where(eq(inventoryMaster.productId, productId)).limit(1);
  return (stock?.quantity ?? 0) > 0 ? null : SOLD_OUT_AT_SCHEDULE;
}

/** Shared by publish() and update(): reserves one unit of this tenant's monthly eBay-sync
 *  quota, throwing EbaySyncQuotaExceededError if the plan's maxEbaySyncsPerMonth limit is
 *  already used up. Call immediately before the real eBay API call it's gating. */
async function reserveEbaySyncQuota(db: ReturnType<typeof getDb>, tenantId: string): Promise<void> {
  const billing = await getTenantBillingStatus(db, tenantId);
  const limit = getPlanLimits(billing?.plan ?? "standard").maxEbaySyncsPerMonth;
  const reserved = await tryReserveMonthlyEbaySync(db, tenantId, limit);
  if (!reserved) {
    throw new EbaySyncQuotaExceededError(limit);
  }
}

/**
 * Item #2 of the hardening list ("動的安全在庫"): recomputes and persists the product's
 * safety-stock buffer from real sales velocity + eBay sync confidence (see
 * computeDynamicSafetyStock) on every sync cycle, rather than trusting a value someone
 * set by hand once.
 *
 * Also applies item #5 of the second hardening round ("予測型在庫制御"): on top of that
 * buffer, withholds one extra unit specifically for a product whose current sales pace
 * would sell it out within days (see predictStockoutRisk) -- not every product, only the
 * ones actually at risk, since a slow-moving item doesn't need the extra caution.
 *
 * Returns the freshly-computed total buffer so the caller doesn't need to re-read the row
 * it just wrote.
 */
async function resolveSafetyStockBuffer(db: ReturnType<typeof getDb>, tenantId: string, productId: string): Promise<number> {
  const { recommendedBuffer } = await computeDynamicSafetyStock(db, tenantId, productId, "ebay");
  const risk = await predictStockoutRisk(db, tenantId, productId);
  const totalBuffer = recommendedBuffer + (risk.highRisk ? PREEMPTIVE_STOCKOUT_BUFFER : 0);
  await db
    .update(inventoryMaster)
    .set({ safetyStockBuffer: totalBuffer, updatedAt: new Date() })
    .where(eq(inventoryMaster.productId, productId));
  return totalBuffer;
}

/**
 * Item A of the third hardening round ("チャネル障害時の隔離モード -- eBay障害中はeBay
 * だけ自動隔離し、BASEは正常運用を継続"). handler() already fails fast on an auth failure
 * (getValidAccessToken throws before publish()/update() are ever reached), so this mainly
 * catches the other isolation trigger: a channel that's healthy on auth but has been
 * hitting real 429/5xx responses. Failing here, before touching product/draft/inventory at
 * all, avoids wasting an attempt on an eBay call already known likely to fail the same way.
 */
async function enforceChannelNotIsolated(db: ReturnType<typeof getDb>, tenantId: string): Promise<void> {
  const isolation = await isChannelIsolated(db, tenantId, "ebay");
  if (isolation.isolated) {
    throw new EbayPausedError(isolation.reasons);
  }
}

/** How long a send waits before looking again whether eBay answers. */
export const EBAY_PAUSED_RECHECK_MS = 5 * 60_000;

/**
 * eBay is failing, or refusing our login, and is left alone for a while. Not this job's
 * failure: it waits without spending an attempt. It used to fail once a minute, so its five
 * attempts were gone before the 15-minute pause was over and the change was never sent.
 */
export class EbayPausedError extends Error {
  constructor(reasons: string[]) {
    super(`eBay is currently isolated (${reasons.join("; ")}). Sync is paused until it recovers.`);
    this.name = "EbayPausedError";
  }
}

/**
 * Item #5 of the hardening list ("AI誤出品防止Gate"): before pushing an AI draft to eBay,
 * verifies it was actually generated from the product's *current* content. product_master's
 * contentHash covers title/description/price/images together, so any change to any of them
 * since the draft was written makes them diverge — the draft's title/description/condition/
 * item specifics may no longer describe the real product. Rather than trying to fuzzy-match
 * text (unreliable and itself a source of false confidence), this reuses the exact hash this
 * platform already computes and compares elsewhere (product-fetch's own no-op detection),
 * so "does the draft still match?" is an objective yes/no, not a guess.
 *
 * On a mismatch: halts (throws, blocking this publish/update) and enqueues a fresh
 * ai_generate job so a matching draft exists for the *next* attempt -- "自動停止・再生成".
 */
async function enforceContentConsistency(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  product: { id: string; title: string; descriptionJa: string; priceJpy: number; images: string[]; contentHash: string },
  draft: { id: string; sourceContentHash: string; sourcePriceJpy: number | null } | undefined,
): Promise<Exclude<DraftFreshness, "stale">> {
  // A price-only change keeps the draft (its English text still describes the product) and
  // is repriced on the way out -- see draftFreshness and draftPriceCents.
  const freshness = draft ? draftFreshness(draft, product) : "stale";
  if (freshness !== "stale") return freshness;

  // Asked once: this runs again every few minutes while the new text is waited for.
  const state = await englishRewriteState(db, tenantId, product.id, product.contentHash);
  if (state) throw new StaleDraftError(product.id, state === "held");

  const queues = getQueueUrls();
  await enqueue(
    queues.aiGenerate,
    // `retry` per outdated draft: content that went back to what it was once has to be written
    // again, while asking twice about the same draft is still one job's work. `reviewFirst`: not
    // on eBay yet, it was approved with another text, so auto-publish does not send this one.
    { type: "ai_generate", tenantId, productId: product.id, reviewFirst: true, ...(draft ? { retry: `stale:${draft.id}` } : {}) },
    `${tenantId}:ai-generate:${product.id}:${product.contentHash}`,
  );

  await recordAuditLog(db, {
    tenantId,
    actor: "system:ebay-sync-worker",
    action: "ai_draft_stale_regeneration_triggered",
    entityType: "product",
    entityId: product.id,
    before: { draftSourceContentHash: draft?.sourceContentHash ?? null },
    after: { currentContentHash: product.contentHash },
  });

  throw new StaleDraftError(product.id);
}

/**
 * The AI draft predates the product's current BASE content and a regeneration was just
 * queued. Not a failure: the handler waits for the new draft instead of marking the listing
 * "error" or spending retry attempts (see its catch block).
 */
export class StaleDraftError extends Error {
  constructor(
    productId: string,
    /** No new draft is coming: it needs something only the seller can give, or kept failing. */
    readonly needsSeller = false,
  ) {
    super(
      `AI draft for product ${productId} no longer matches the product's current content ` +
        `(BASE title/description/price/images changed since the draft was generated). ` +
        `Blocking this eBay sync and enqueuing regeneration; retry once the new draft is approved.`,
    );
    this.name = "StaleDraftError";
  }
}

/** How long a publish waits before checking again for the regenerated draft. */
const STALE_DRAFT_RECHECK_MS = 5 * 60_000;

/** How long a send waits while the product's sales or stock look unusual (the check looks back an hour). */
const UNUSUAL_STOCK_RECHECK_MS = 15 * 60_000;

/** Unusual sales or stock: passes on its own, so it waits rather than failing. */
class UnusualStockError extends Error {
  constructor(productId: string, reasons: string[]) {
    super(`Sync paused for product ${productId}: unusual activity detected (${reasons.join("; ")}).`);
    this.name = "UnusualStockError";
  }
}

/**
 * Item #1 of the second hardening round ("異常検知 -- 通常と違う在庫変動・価格変動・
 * 大量注文を自動検知して同期を一時停止"). Checks the product's recent inventory activity
 * (mass orders, an abnormally large single sale, a suspicious BASE stock swing — see
 * detectInventoryAnomaly) and the price against the last one synced there (holdPriceSwing).
 * Better to pause than to propagate what might be corrupted source data or a burst that looks
 * more like fraud/error than organic demand. Neither pause may outlast its cause (decision 180):
 * this one waits until the last hour looks ordinary again.
 */
async function enforceUsualStock(db: ReturnType<typeof getDb>, tenantId: string, productId: string): Promise<void> {
  const { reasons } = await detectInventoryAnomaly(db, tenantId, productId);
  if (reasons.length === 0) return;
  await recordPause(db, tenantId, productId, reasons);
  throw new UnusualStockError(productId, reasons);
}

async function recordPause(db: ReturnType<typeof getDb>, tenantId: string, productId: string, reasons: string[]): Promise<void> {
  await recordAuditLog(db, {
    tenantId,
    actor: "system:ebay-sync-worker",
    action: "anomaly_detected_sync_paused",
    entityType: "product",
    entityId: productId,
    after: { reasons },
  });
}

/**
 * A BASE price far from the one eBay's price was made for, on a live listing: maybe a slip. True
 * keeps eBay's price until the seller decides one on the product's page; a price they set in this
 * service is their decision already.
 */
async function holdPriceSwing(db: ReturnType<typeof getDb>, tenantId: string, product: ProductRow, listing: ListingRow | undefined): Promise<boolean> {
  const reason = await priceSwingToAsk(db, tenantId, product, listing?.lastSyncedPriceJpy ?? null);
  if (!reason) return false;
  await recordPause(db, tenantId, product.id, [reason]);
  return true;
}

/**
 * Processes a retried ebay_tracking_upload job -- reached only once admin-api's own
 * synchronous first attempt (in its SHIPPED-transition route) has already failed and the
 * resulting sync_errors row was requeued here through the same retry path every other eBay
 * job type uses (POST /admin/sync-errors/{id}/retry, or this queue's own dead-job redrive).
 * Never re-registers a shipment eBay already has a fulfillment record for: a retried job can
 * still be reprocessed more than once for a single logical retry, and
 * orders.ebayTrackingSyncedAt is the one durable signal of "already succeeded."
 *
 * The sync_jobs row id itself never travels in the jobs-table payload (only tenantId/orderId
 * do) -- this reconstructs the same deterministic idempotencyKey admin-api used to create the
 * sync_jobs row and looks it up by that, rather than needing every retry payload to carry it.
 */
export async function processTrackingUploadRetry(
  db: ReturnType<typeof getDb>,
  adapter: EbayAdapter,
  message: EbaySyncMessage,
  jobId: string,
): Promise<{ retryable: boolean }> {
  const orderId = message.orderId;
  if (!orderId) {
    console.error(`ebay-sync-worker: ebay_tracking_upload job ${jobId} is missing orderId`);
    return { retryable: false };
  }

  const idempotencyKey = `${message.tenantId}:ebay-tracking-upload:${orderId}`;
  const job = await getSyncJobByIdempotencyKey(db, message.tenantId, idempotencyKey);

  try {
    const order = await getOrderById(db, message.tenantId, orderId);
    if (!order) throw new Error(`orders row not found for id ${orderId}`);

    if (order.ebayTrackingSyncedAt) {
      if (job) await markSyncJobCompleted(db, job.id);
      return { retryable: false };
    }
    if (!order.ebayLineItemId || !order.trackingNumber || !order.shippingCarrierCode) {
      throw new Error(`order ${orderId} is missing its eBay line item id, tracking number, or carrier code`);
    }

    const [accountId] = await listConnectedAccountIds(db, message.tenantId, "ebay");
    if (!accountId) throw new Error("No eBay account connected — complete eBay OAuth first");
    const accessToken = await getValidAccessToken(db, message.tenantId, adapter, accountId);

    // Every run here follows a failed attempt, which may have reached eBay though its answer
    // never came back: a second call would register the same parcel twice.
    if (!(await adapter.hasShippingFulfillment(accessToken, order.externalOrderId, order.ebayLineItemId, order.trackingNumber))) {
      await adapter.createShippingFulfillment(
        accessToken,
        order.externalOrderId,
        order.ebayLineItemId,
        order.quantity,
        order.trackingNumber,
        order.shippingCarrierCode,
      );
    }
    await markEbayTrackingSynced(db, message.tenantId, orderId);
    if (job) {
      await markSyncJobCompleted(db, job.id);
      await resolveTrackingErrors(db, message.tenantId, job.id);
    }
    return { retryable: false };
  } catch (err) {
    const error = err as Error;
    if (job) await markSyncJobFailed(db, job.id, job.attempts);
    await recordSyncError(db, {
      tenantId: message.tenantId,
      jobId: job?.id ?? null,
      channel: "ebay",
      productId: message.productId ?? null,
      errorCode: "ebay_tracking_sync_failed",
      errorMessage: error.message,
      payload: { jobId },
    });
    // A refused number is not taken the next time either: it waits for the seller to correct it.
    return { retryable: !(err instanceof EbayApiError && err.isRefusal) };
  }
}

/**
 * Claims and processes a batch of pending ebay_sync jobs -- what used to arrive as an
 * SQSEvent's Records for a batch-sized Lambda invocation. Whatever triggers this (a Vercel
 * Cron hit, a Supabase database webhook on INSERT) doesn't matter to this function: it just
 * drains whatever's currently claimable, same as the old SQS consumer did per invocation.
 */
export async function handler(): Promise<{ processed: number; failed: number }> {
  const db = getDb();
  const creds = await getAppCredentials<EbayAppCredentials>("ebay");
  const adapter = createEbayAdapter(creds);
  const batch = await claimJobs<EbaySyncMessage>("ebay_sync", BATCH_SIZE);

  let processed = 0;
  let failed = 0;

  for (const job of batch) {
    const message = job.payload;

    if (message.type === "ebay_tracking_upload") {
      const { retryable } = await processTrackingUploadRetry(db, adapter, message, job.id);
      if (retryable) {
        await failJob(db, job.id, "ebay_tracking_upload failed -- see sync_errors");
        failed++;
      } else {
        await completeJob(db, job.id);
        processed++;
      }
      continue;
    }

    const idempotencyStore = getIdempotencyStore(message.tenantId);

    try {
      const [accountId] = await listConnectedAccountIds(db, message.tenantId, "ebay");
      if (!accountId) throw new Error("No eBay account connected — complete eBay OAuth first");
      const accessToken = await getValidAccessToken(db, message.tenantId, adapter, accountId);

      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, message.tenantId), eq(productMaster.id, message.productId)))
        .limit(1);
      if (!product) throw new Error(`product_master row not found for id ${message.productId}`);

      const [listing] = await db
        .select()
        .from(channelListings)
        .where(and(eq(channelListings.productId, product.id), eq(channelListings.channel, "ebay")))
        .limit(1);
      if (!listing) throw new Error(`No eBay channel_listings row for product ${product.id}`);

      // Already on eBay (externalId is set only by a successful publish and never cleared; a
      // failed update leaves it "error" but still live): a publish request -- a manual
      // re-approval, or one queued before the listing went live -- must not create it a second
      // time. Send the current content as an update instead. "delisted" (offboarding, or ended
      // on eBay itself) is the one state where a publish really does mean listing it again.
      const alreadyLive = Boolean(listing.externalId) && listing.status !== "delisted";
      if (
        message.type === "ebay_publish" &&
        !alreadyLive &&
        message.approvedContent &&
        message.approvedContent !== (await approvedContentKey(db, message.tenantId, product.id))
      ) {
        // Corrected (or rewritten from a changed BASE page) while this job waited or was being
        // retried: nobody has approved what it would list now. After a refusal the listing
        // already shows why and asks for a new approval; that reason stays.
        if (listing.status !== "error") {
          await db
            .update(channelListings)
            .set({ lastError: CHANGED_AFTER_APPROVAL, updatedAt: new Date() })
            .where(and(eq(channelListings.productId, product.id), eq(channelListings.channel, "ebay")));
        }
        await recordAuditLog(db, {
          tenantId: message.tenantId,
          actor: "system:ebay-sync-worker",
          action: "ebay_publish_held_changed_after_approval",
          entityType: "product",
          entityId: product.id,
        });
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      const missed = message.type === "ebay_publish" && !alreadyLive && message.scheduledFor ? await scheduleMissed(db, message.tenantId, product.id) : null;
      if (missed) {
        await db
          .update(channelListings)
          .set({ lastError: missed, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, product.id), eq(channelListings.channel, "ebay")));
        await recordAuditLog(db, {
          tenantId: message.tenantId,
          actor: "system:ebay-sync-worker",
          action: "ebay_scheduled_publish_held",
          entityType: "product",
          entityId: product.id,
          after: { reason: missed },
        });
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (message.type === "ebay_publish" && !alreadyLive) {
        // Listing it again after it ended is not the first listing repeated, though the content
        // may be the same: the earlier listing's time tells them apart.
        // (One the seller made and linked here has no such time: when it was linked, instead.)
        const earlier = listing.publishedAt ?? listing.lastSyncedAt;
        const again = earlier ? [String(earlier.getTime())] : [];
        const key = buildIdempotencyKey(message.tenantId, ["ebay_publish", product.id, product.contentHash, ...again]);
        await withIdempotency(idempotencyStore, key, () => publish(db, message.tenantId, adapter, accessToken, product.id, message.acceptedFeeUsdCents, message.auto === true));
      } else if (!listing.externalId) {
        // An update queued before the listing was found to have ended: nothing is there to update.
        if (message.changeId) await settleChangeTarget(db, message.tenantId, message.changeId, "ebay", "failed", "eBay に出ていないため、送っていません。");
        await completeJob(db, job.id);
        processed++;
        continue;
      } else {
        const key = ebayUpdateKey(message.tenantId, product.id, job.id);
        await withIdempotency(idempotencyStore, key, () =>
          update(db, message.tenantId, adapter, accessToken, product.id, listing.externalId!, message.changeId),
        );
      }
      if (message.changeId) await settleChangeTarget(db, message.tenantId, message.changeId, "ebay", "applied");
      // The send went through: this product's earlier eBay failures it proves over leave the
      // error list. A price hold stays after an update, which can succeed while leaving the
      // price unchanged because of that very hold.
      await resolveProductSyncErrors(db, {
        tenantId: message.tenantId,
        productId: product.id,
        channel: "ebay",
        errorCodes: message.type === "ebay_publish" && !alreadyLive ? RESOLVED_BY_PUBLISH : RESOLVED_BY_UPDATE,
      });
      await completeJob(db, job.id);
      processed++;
    } catch (err) {
      const error = err as Error;
      // The admin screen shows each edit's eBay result. A later successful retry still moves
      // it to "applied"; "failed" only records the latest attempt.
      if (message.changeId && error.name !== "IdempotencyInProgressError" && !(error instanceof ImageMeasureDeferredError) && !(error instanceof EbayPausedError) && !(error instanceof UnusualStockError)) {
        await settleChangeTarget(db, message.tenantId, message.changeId, "ebay", "failed", changeFailureMessage(error));
      }
      if (error instanceof StaleDraftError) {
        // Waiting for the regenerated draft, which is not a sync failure: the listing keeps its
        // status (a live one stays "published"), and no attempt is spent. An update is done
        // here -- ai-generate-worker queues a fresh ebay_update for a live listing once the new
        // draft exists. A publish checks back for the new draft, if there will be one.
        if (message.type === "ebay_update") {
          await completeJob(db, job.id);
          processed++;
        } else if (error.needsSeller) {
          await db
            .update(channelListings)
            .set({ lastError: CHANGED_AFTER_APPROVAL, updatedAt: new Date() })
            .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay"), notInArray(channelListings.status, ["error", "published"])));
          await recordAuditLog(db, {
            tenantId: message.tenantId,
            actor: "system:ebay-sync-worker",
            action: "ebay_publish_held_changed_after_approval",
            entityType: "product",
            entityId: message.productId,
          });
          await completeJob(db, job.id);
          processed++;
        } else {
          await db
            .update(channelListings)
            .set({ lastError: REWRITING_AFTER_APPROVAL, updatedAt: new Date() })
            .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay"), eq(channelListings.status, "pending_approval")));
          await deferJob(db, job.id, new Date(Date.now() + STALE_DRAFT_RECHECK_MS), "waiting for regenerated AI draft");
        }
        continue;
      }
      if (error instanceof EbayPausedError) {
        await deferJob(db, job.id, new Date(Date.now() + EBAY_PAUSED_RECHECK_MS), error.message);
        // The seller just approved it: say why it is not on eBay yet.
        if (message.type === "ebay_publish") {
          await db
            .update(channelListings)
            .set({ lastError: "eBay がうまく応答していないため、待っています。応答が戻ったら自動で送ります。もう一度承認する必要はありません。", updatedAt: new Date() })
            .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        }
        continue;
      }
      if (error instanceof UnusualStockError) {
        await deferJob(db, job.id, new Date(Date.now() + UNUSUAL_STOCK_RECHECK_MS), error.message);
        if (message.type === "ebay_publish") {
          await db
            .update(channelListings)
            .set({ lastError: "短い間にたくさん売れたか、在庫の数が急に大きく変わったため、出品を待っています。落ち着いたら自動で送ります。もう一度承認する必要はありません。", updatedAt: new Date() })
            .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        }
        continue;
      }
      if (error instanceof ImageMeasureDeferredError) {
        // Out of this invocation's fetch budget, not a failure: no attempt spent.
        await deferJob(db, job.id, new Date(Date.now() + IMAGE_MEASURE_RETRY_MS), error.message);
        continue;
      }
      if (error instanceof BaseCheckDeferredError) {
        await deferJob(db, job.id, new Date(Date.now() + BASE_CHECK_RETRY_MS), error.message);
        continue;
      }
      if (error instanceof HiddenOnBaseError) {
        // Not an error to list: a shop with fifty items in preparation would get fifty of them.
        await db
          .update(channelListings)
          .set({ status: "pending_approval", lastError: error.message, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay"), ne(channelListings.status, "published")));
        await recordAuditLog(db, {
          tenantId: message.tenantId,
          actor: "system:auto-publish",
          action: "ebay_auto_publish_held",
          entityType: "product",
          entityId: message.productId,
          after: { reasons: ["hidden_on_base"] },
        });
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (error instanceof BaseItemHoldError) {
        // Waits for the seller, with the reason shown, as too-small photos do.
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "base_item_hold",
          errorMessage: error.message,
          payload: { jobId: job.id, reason: error.reason },
        });
        await db
          .update(channelListings)
          .set({ status: "pending_approval", lastError: error.message, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (error instanceof ConditionNotAllowedError) {
        // Waits for the merchant to choose a condition the category has.
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ebay_condition_not_allowed",
          errorMessage: error.message,
          payload: { jobId: job.id, ...error.check },
        });
        await db
          .update(channelListings)
          .set({ status: "pending_approval", lastError: error.message, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (error instanceof ListingSetupMissingError) {
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ebay_listing_setup_missing",
          errorMessage: error.message,
          payload: { jobId: job.id },
        });
        await db
          .update(channelListings)
          .set({ status: "pending_approval", lastError: error.message, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (error instanceof ListingFeeTooHighError) {
        const lastError = listingFeeHoldMessage(error.usdCents);
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ebay_listing_fee_hold",
          errorMessage: lastError,
          payload: { jobId: job.id, usdCents: error.usdCents },
        });
        await db
          .update(channelListings)
          .set({ status: "pending_approval", lastError, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (error instanceof NoUsableImagesError) {
        // Retrying cannot help until the merchant replaces the photos in BASE: the listing
        // waits for approval again, with the reason shown, as a price hold does.
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ebay_images_too_small",
          errorMessage: error.message,
          payload: { jobId: job.id, tooSmall: error.plan.tooSmall },
        });
        await db
          .update(channelListings)
          .set({ status: "pending_approval", lastError: error.message, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (error instanceof PriceGuardHoldError) {
        // Waiting for the merchant's profit settings (or a fresh FX rate): not a failure, no
        // retry spent. The listing waits for approval again, with the reason shown.
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "price_guard_hold",
          errorMessage: priceHoldMessage(error.reasons),
          payload: { jobId: job.id, reasons: error.reasons },
        });
        await db
          .update(channelListings)
          .set({ status: "pending_approval", lastError: priceHoldMessage(error.reasons), updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        await recordAuditLog(db, {
          tenantId: message.tenantId,
          actor: "system:ebay-sync-worker",
          action: "ebay_publish_price_held",
          entityType: "product",
          entityId: message.productId,
          after: { reasons: error.reasons },
        });
        await completeJob(db, job.id);
        processed++;
        continue;
      }
      if (error instanceof EbaySyncQuotaExceededError) {
        // Not retryable until next month -- acknowledged (completeJob), not retried, matching
        // how ai-generate-worker's own AiQuotaExceededError is handled.
        // Once per product: its stock may move many times before the month is over.
        await recordRepeatedSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ebay_sync_quota_exceeded",
          errorMessage: error.message,
          payload: { jobId: job.id, limit: error.limit },
        });
        await db
          .update(channelListings)
          .set({
            // A listing already live on eBay must stay "published" even while this
            // month's quota blocks it -- product-fetch's propagation gate and
            // inventory-sync-worker only ever push stock/content to a "published"
            // listing, and nothing else ever flips status back once quota resets next
            // month, so marking it "error" here would permanently exclude it from
            // resyncing (an eBay-side oversell risk). Only an ebay_publish hitting
            // quota is accurately "error" -- nothing is live on eBay for it yet.
            ...(message.type === "ebay_publish" ? { status: statusAfterFailedSend() } : {}),
            lastError: quotaMessage(error),
            updatedAt: new Date(),
          })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
        await completeJob(db, job.id);
        continue;
      }
      const sellerSetupRequired = isNonRetryableEbaySellerSetupError(error);
      if (error.name !== "IdempotencyInProgressError") {
        // sync_errors keeps the raw error.message (full status+body) for ops debugging;
        // channel_listings.lastError is seller-facing, so when eBay's response carries its
        // own human-readable message (and sometimes an actionable URL, e.g. a seller
        // registration link for SELLING_PRIVILEGE_REQUIRED), show that instead of a raw
        // JSON blob no seller using this platform could otherwise act on.
        const refusal = ebayAnswer(error);
        const displayError = refusal?.userMessage
          ? refusal.actionUrl
            ? `${refusal.userMessage}\n\n次のステップ: ${refusal.actionUrl}`
            : refusal.userMessage
          : error.message;
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: sellerSetupRequired ? "ebay_seller_setup_required" : `${message.type}_failed`,
          errorMessage: error.message,
          payload: { jobId: job.id, retryable: !sellerSetupRequired },
        });
        await db
          .update(channelListings)
          .set({ status: statusAfterFailedSend(), lastError: displayError, updatedAt: new Date() })
          .where(and(eq(channelListings.productId, message.productId), eq(channelListings.channel, "ebay")));
      }
      // A seller account blocked by eBay cannot recover through retries.
      // Preserve the actionable error in sync_errors/channel_listings, acknowledge
      // this job, and let the seller requeue it after completing eBay onboarding.
      // Only match explicit seller-privilege messages: errorId 25002 alone can
      // also mean invalid/missing item specifics and is NOT a reliable classifier.
      if (sellerSetupRequired) {
        await completeJob(db, job.id);
        continue;
      }
      // eBay read the listing and refused it, twice (its 4xx answers are about the request; its
      // own faults are 5xx). The seller has been told what to correct and to approve again, so
      // this approval ends here.
      if (message.type === "ebay_publish" && job.attempts >= 1 && ebayAnswer(error)?.isRefusal) {
        await completeJob(db, job.id);
        failed++;
        continue;
      }
      await failJob(db, job.id, error.message);
      failed++;
    }
  }

  return { processed, failed };
}

/** eBay's own answer inside a failure, also when the update was rolled back because of it. */
function ebayAnswer(error: unknown): EbayApiError | null {
  const cause = error instanceof EbayPartialUpdateRolledBackError ? error.cause : error;
  return cause instanceof EbayApiError ? cause : null;
}

/**
 * The number a live listing should show: the stock less this shop's safety buffer, and 0 while
 * it is paused because it would sell at a loss (V15). Undefined when the stock is not known.
 */
async function liveQuantity(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  product: { id: string; sourceChannel: string },
  pausedReason: string | null | undefined,
): Promise<number | undefined> {
  const [inventory] = await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, product.id)).limit(1);
  if (pausedReason) return 0;
  if (!inventory) return undefined;
  return calculateChannelAvailableQuantity(inventory.quantity, await resolveSafetyStockBuffer(db, tenantId, product.id), "ebay", product.sourceChannel);
}

/**
 * Sends the stock alone when the rest of an update cannot go now (eBay refused the text or
 * price, or the English text is being rewritten). An update is all or nothing on eBay, so
 * without this a refused word would leave a sold item for sale. Never replaces the real
 * outcome: if this fails too, the caller's own error is the one that counts.
 */
async function sendStockAlone(adapter: EbayAdapter, accessToken: string, externalId: string, quantity: number | undefined): Promise<void> {
  if (quantity === undefined) return;
  try {
    await adapter.setInventory(accessToken, externalId, quantity);
  } catch (err) {
    console.warn(`eBay stock-only update failed too for ${externalId}: ${(err as Error).message.slice(0, 500)}`);
  }
}

/** What the seller reads when the month's updates are used up. */
function quotaMessage({ limit, stockSent }: EbaySyncQuotaExceededError): string {
  const spent = `今月の eBay への送信回数(${limit.toLocaleString("ja-JP")}回)を使い切ったため、`;
  return stockSent ? `${spent}値段や説明の変更は送っていません。在庫の数だけ送りました。` : `${spent}eBay に送っていません。来月になると、また使えます。`;
}

/** What the admin screen shows for an edit eBay did not take: eBay's own message when it has one. */
function changeFailureMessage(error: Error): string {
  const refusal = ebayAnswer(error);
  if (refusal?.userMessage) return refusal.userMessage;
  if (error instanceof PriceGuardHoldError) return priceHoldMessage(error.reasons);
  if (error instanceof EbaySyncQuotaExceededError) return quotaMessage(error);
  return error.message;
}

export async function publish(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  adapter: EbayAdapter,
  accessToken: string,
  productId: string,
  acceptedFeeUsdCents = 0,
  auto = false,
) {
  await enforceChannelNotIsolated(db, tenantId);

  const confidence = await computeSyncConfidence(db, tenantId, "ebay");
  if (confidence.score < SYNC_CONFIDENCE_PUBLISH_THRESHOLD && confidence.failureCount >= MIN_FAILURES_TO_PAUSE_PUBLISHING) {
    throw new Error(
      `eBay sync confidence too low to publish new listings (score ${confidence.score}/100 over the last ` +
        `${confidence.windowHours}h: ${confidence.successCount} synced / ${confidence.failureCount} failed, ` +
        `${confidence.outOfOrderEventCount}/${confidence.totalEventCount} inventory events out of order). ` +
        `Publishing is paused until sync quality recovers; existing listings still receive updates.`,
    );
  }

  const ebaySetup = await getEbayListingSetup(db, tenantId);
  if (!ebaySetup) throw new ListingSetupMissingError();

  const [product] = await db.select().from(productMaster).where(eq(productMaster.id, productId)).limit(1);
  if (!product) throw new Error(`product not found: ${productId}`);

  const [draft] = await db
    .select()
    .from(aiListingDraft)
    .where(eq(aiListingDraft.productId, productId))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(1);
  if (!draft) throw new Error(`no AI listing draft found for product ${productId}`);

  const freshness = await enforceContentConsistency(db, tenantId, product, draft);

  await enforceBaseItemListable(db, tenantId, product.sku, auto);

  // Before any eBay call: a listing whose every photo eBay may refuse is not attempted.
  const imagePlan = await resolveEbayImages(db, product);
  if (imagePlan.use.length === 0 && imagePlan.tooSmall.length > 0) throw new NoUsableImagesError(imagePlan);

  const [listing] = await db
    .select()
    .from(channelListings)
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  await enforceUsualStock(db, tenantId, productId);

  const [inventory] = await db.select().from(inventoryMaster).where(eq(inventoryMaster.productId, productId)).limit(1);

  await refreshEbayBuyerShipping(db, tenantId, adapter, accessToken);
  const { priceUsd: resolvedPrice } = await resolvePriceUsd(db, tenantId, "publish", product, draft, freshness, listing);
  const priceUsd = resolvedPrice!;
  const primaryCategory = draft.categoryCandidates[0];
  if (!primaryCategory) throw new Error(`AI draft for product ${productId} has no category candidate`);

  const safetyStockBuffer = inventory ? await resolveSafetyStockBuffer(db, tenantId, productId) : 0;
  const availableQuantity = calculateChannelAvailableQuantity(
    inventory?.quantity ?? 0,
    safetyStockBuffer,
    "ebay",
    product.sourceChannel,
  );

  // Verify the draft's itemSpecifics against eBay's own real, per-category required aspects
  // before spending a publish attempt on it — the check itself is a live API call, never a
  // guessed/hardcoded requirements list, consistent with this platform's "never assert
  // unverified facts" principle applied to our own preflight logic too.
  const appAccessToken = await adapter.getApplicationAccessToken();
  const requiredAspects = await adapter.getRequiredItemAspects(appAccessToken, primaryCategory.ebayCategoryId);
  // Fill any still-null required aspect eBay itself has a standard, correct placeholder for
  // (currently: Brand -> "Unbranded") before checking what's genuinely missing -- see
  // applyStandardAspectFallbacks's own doc comment for why this stays narrow. Real, confirmed
  // values from the AI draft are never touched.
  // The merchant's own entries for this product (review screen) win over the draft's.
  const itemSpecifics = applyStandardAspectFallbacks(mergeMerchantAspects(draft.itemSpecifics, product.merchantAspects), requiredAspects);
  const missingAspects = findMissingRequiredAspects(itemSpecifics, requiredAspects);
  if (missingAspects.length > 0) {
    throw new Error(
      `AI draft for product ${productId} is missing eBay-required item specifics for category ` +
        `${primaryCategory.ebayCategoryId} (${primaryCategory.label}): ${missingAspects.join(", ")}`,
    );
  }

  const conditionCheck = await checkConditionForCategory(db, adapter, primaryCategory.ebayCategoryId, draft.condition);
  if (conditionCheck.status !== "ok") throw new ConditionNotAllowedError(conditionCheck);

  const listingPayload = {
    titleEn: draft.titleEn,
    descriptionHtmlEn: await withShopTemplate(db, tenantId, withoutKeywordLinesHtml(draft.descriptionHtmlEn), primaryCategory.ebayCategoryId),
    priceUsd: Math.round(priceUsd * 100) / 100,
    quantity: availableQuantity,
    images: imagePlan.use,
    categoryId: primaryCategory.ebayCategoryId,
    condition: conditionCheck.send,
  };
  // Item #3 of the third hardening round ("多段階フェイルセーフ", stage 3 -- 最終安全ルール).
  // Every field this actually sends to eBay, checked against plain, unconditional
  // invariants right before the call -- independent of every gate above, so a bug in any
  // one of them still can't push a listing with a negative price or an empty title.
  const safetyCheck = finalSafetyCheckForNewListing(listingPayload);
  if (!safetyCheck.safe) {
    throw new Error(`Refusing to publish product ${productId} to eBay: ${safetyCheck.violations.join("; ")}`);
  }

  await reserveEbaySyncQuota(db, tenantId);
  let externalId: string;
  let listingFeeUsdCents: number | undefined;
  try {
    ({ externalId, listingFeeUsdCents } = await adapter.createListing(accessToken, {
      productId,
      sku: product.sku,
      ...listingPayload,
      itemSpecifics,
      ebay: ebaySetup,
      // The usual fee past the free listings is what the settings page tells sellers about;
      // anything above it is asked about first.
      maxListingFeeUsdCents: Math.max(EBAY_INSERTION_FEE_USD_CENTS, acceptedFeeUsdCents),
    }));
  } catch (err) {
    // The reservation above already consumed one unit of quota; refund it so a failed
    // attempt (eBay rejection, network error) isn't charged against the tenant's monthly
    // limit -- same "no charge on failure" guarantee as AI generation's own quota.
    await releaseMonthlyEbaySyncReservation(db, tenantId);
    throw err;
  }

  await db
    .update(channelListings)
    .set({
      externalId,
      status: "published",
      lastSyncedAt: new Date(),
      lastError: null,
      lastSyncedPriceJpy: product.priceJpy,
      lastSyncedPriceUsdCents: listingPayload.priceUsd !== undefined ? Math.round(listingPayload.priceUsd * 100) : null,
      publishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")));

  await db.update(productMaster).set({ status: "active", updatedAt: new Date() }).where(eq(productMaster.id, productId));

  await recordAuditLog(db, {
    tenantId,
    actor: "system:ebay-sync-worker",
    action: "ebay_listing_published",
    entityType: "product",
    entityId: productId,
    after: { externalId, priceUsd, ...(listingFeeUsdCents !== undefined ? { listingFeeUsdCents } : {}) },
  });
}

export async function update(
  db: ReturnType<typeof getDb>,
  tenantId: string,
  adapter: EbayAdapter,
  accessToken: string,
  productId: string,
  externalId: string,
  /** The edit made here that this update sends, when there is one. */
  changeId?: string,
) {
  await enforceChannelNotIsolated(db, tenantId);

  const [product] = await db.select().from(productMaster).where(eq(productMaster.id, productId)).limit(1);
  if (!product) throw new Error(`product not found: ${productId}`);

  const [draft] = await db
    .select()
    .from(aiListingDraft)
    .where(eq(aiListingDraft.productId, productId))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(1);

  const [listing] = await db
    .select()
    .from(channelListings)
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  // A listing the seller made on eBay and linked here keeps their text, price and photos: of the
  // draft it gets only what they wrote or chose here (decision 215).
  const own = isSellersOwnListing(listing) ? sellersOwnParts(draft, product) : null;

  let freshness: DraftFreshness = draft ? draftFreshness(draft, product) : "stale";
  if (!own || own.titleEn || own.descriptionHtmlEn) {
    try {
      freshness = await enforceContentConsistency(db, tenantId, product, draft);
    } catch (err) {
      // The new English text can take until tomorrow (the day's AI limit); the stock cannot wait.
      if (err instanceof StaleDraftError) {
        await sendStockAlone(adapter, accessToken, externalId, await liveQuantity(db, tenantId, product, listing?.pausedReason));
      }
      throw err;
    }
  }

  // The live listing keeps the photos it has when every BASE photo is too small (sending
  // none would be refused, and sending them could get the listing blocked).
  const sendPhotos = !own || (changeId !== undefined && Boolean((await getProductChange(db, tenantId, changeId))?.fields.images));
  const imagePlan = sendPhotos ? await resolveEbayImages(db, product) : null;

  try {
    await enforceUsualStock(db, tenantId, productId);
  } catch (err) {
    if (err instanceof UnusualStockError) {
      await sendStockAlone(adapter, accessToken, externalId, await liveQuantity(db, tenantId, product, listing?.pausedReason));
    }
    throw err;
  }
  const priceHeld = await holdPriceSwing(db, tenantId, product, listing);

  // A draft with no USD price of its own used to send no price at all here, so a BASE price
  // change never reached eBay. Recompute it (as publish() does) whenever the yen price moved
  // since the last successful sync; otherwise leave eBay's price as it is. V15: with a profit
  // policy the guard decides (see resolvePriceUsd).
  const { priceUsd } = priceHeld ? { priceUsd: undefined } : await resolvePriceUsd(db, tenantId, "update", product, own && !own.price ? undefined : draft, freshness, listing);

  // Also re-syncs quantity (with the safety-stock buffer applied) on every content update —
  // previously only the initial publish ever pushed a quantity, so a BASE restock after
  // publish never reached eBay at all.
  const availableQuantity = await liveQuantity(db, tenantId, product, listing?.pausedReason);

  // Same standard-placeholder fallback as publish() (see applyStandardAspectFallbacks) --
  // needed here too, not just at publish time: this function always resends the full
  // itemSpecifics on every update (see below), so a still-null Brand would otherwise
  // re-wipe eBay's live listing back to the same missing-required-aspect state on the very
  // next price/quantity update after a successful publish.
  const primaryCategory = draft?.categoryCandidates[0];
  const itemSpecifics = own
    ? own.aspects
    : draft && primaryCategory
      ? applyStandardAspectFallbacks(
          mergeMerchantAspects(draft.itemSpecifics, product.merchantAspects),
          await adapter.getRequiredItemAspects(await adapter.getApplicationAccessToken(), primaryCategory.ebayCategoryId),
        )
      : draft?.itemSpecifics;

  // A live listing already has a condition its category takes. One the category does not take
  // is left out (eBay keeps the current one) rather than stopping a price or stock change.
  const conditionCheck = draft && primaryCategory && (!own || own.condition) ? await checkConditionForCategory(db, adapter, primaryCategory.ebayCategoryId, draft.condition) : null;

  const updatePayload = {
    titleEn: !own || own.titleEn ? draft?.titleEn : undefined,
    descriptionHtmlEn: draft && (!own || own.descriptionHtmlEn) ? await withShopTemplate(db, tenantId, withoutKeywordLinesHtml(draft.descriptionHtmlEn), primaryCategory?.ebayCategoryId) : undefined,
    images: imagePlan && imagePlan.use.length > 0 ? imagePlan.use : undefined,
    priceUsd: priceUsd === undefined ? undefined : Math.round(priceUsd * 100) / 100,
    quantity: availableQuantity,
    condition: conditionCheck?.status === "ok" ? conditionCheck.send : undefined,
  };
  // Item #3 of the third hardening round ("多段階フェイルセーフ", stage 3 -- 最終安全ルール).
  // Only the fields actually being changed are checked -- update() only ever sends a
  // partial payload, so an omitted field is never "invalid", only one explicitly set to
  // something impossible (a negative quantity, a zero price) is.
  const safetyCheck = finalSafetyCheckForUpdate(updatePayload);
  if (!safetyCheck.safe) {
    throw new Error(`Refusing to update product ${productId} on eBay: ${safetyCheck.violations.join("; ")}`);
  }

  try {
    await reserveEbaySyncQuota(db, tenantId);
  } catch (err) {
    // A plan's limit never stops the stock (decision 5): an item sold elsewhere would stay for
    // sale here for the rest of the month. It is not counted, and nothing else goes with it.
    // Unlike sendStockAlone, a failure is thrown: nothing else would send this stock again.
    if (err instanceof EbaySyncQuotaExceededError && availableQuantity !== undefined) {
      await adapter.setInventory(accessToken, externalId, availableQuantity);
      err.stockSent = true;
    }
    throw err;
  }
  try {
    await adapter.updateListing(accessToken, externalId, {
      ...updatePayload,
      // Always resend the draft's item specifics, not just when they change -- eBay's PUT
      // inventory_item is a full replace, so relying on EbayAdapter's "carry over the
      // current value" fallback alone means a required aspect wiped by any earlier failed
      // PUT never gets restored. The DB draft (plus the same standard-placeholder fallback
      // applied above) is the source of truth here.
      itemSpecifics,
      ...(own?.aspects ? { mergeItemSpecifics: true } : {}),
    });
  } catch (err) {
    // Same "no charge on failure" refund as publish() -- see reserveEbaySyncQuota's doc comment.
    await releaseMonthlyEbaySyncReservation(db, tenantId);
    if (err instanceof EbayPartialUpdateRolledBackError) {
      // Item #3 of the second hardening round ("自動ロールバック"): the adapter already
      // reverted eBay's live listing content back to its prior state. Record that it
      // happened; this update attempt still counts as failed and flows through the same
      // sync_errors/retry path as any other update failure below.
      await recordAuditLog(db, {
        tenantId,
        actor: "system:ebay-sync-worker",
        action: "auto_rollback_applied",
        entityType: "product",
        entityId: productId,
        after: { reason: err.message },
      });
    }
    // Refused for what is in it, so trying again will not help: the stock still has to go.
    // (An expired login, a rate limit or an eBay outage would refuse this one as well.)
    const refusal = ebayAnswer(err);
    if (refusal && refusal.status >= 400 && refusal.status < 500 && ![401, 403, 429].includes(refusal.status)) {
      await sendStockAlone(adapter, accessToken, externalId, availableQuantity);
    }
    throw err;
  }

  await db
    .update(channelListings)
    .set({
      // A prior failed update on this same listing (see the SQS handler's catch block
      // above) sets status to "error" -- left uncorrected here, a listing that failed once
      // and then succeeded on retry would stay stuck at "error" forever even with lastError
      // now cleared, since nothing else ever sets it back to "published". product-fetch and
      // inventory-sync-worker both gate further automatic sync on status === "published", so
      // a stuck "error" silently stops all future syncing for this listing, not just the one
      // that actually failed. A successful update always means the listing is live and
      // current, so "published" is always the correct status here.
      status: "published",
      lastSyncedAt: new Date(),
      lastError: null,
      // Held: eBay's price still belongs to the earlier BASE price, which the next one is compared to.
      ...(priceHeld ? {} : { lastSyncedPriceJpy: product.priceJpy }),
      ...(updatePayload.priceUsd !== undefined ? { lastSyncedPriceUsdCents: Math.round(updatePayload.priceUsd * 100) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")));

  // A price went with it, so eBay has this service's price again.
  await resolveProductSyncErrors(db, { tenantId, productId, channel: "ebay", errorCodes: updatePayload.priceUsd !== undefined ? [PRICE_SWING_HOLD, "ebay_price_changed"] : [PRICE_SWING_HOLD] });
  if (priceHeld) {
    await recordSyncError(db, {
      tenantId,
      channel: "ebay",
      productId,
      errorCode: "price_swing_hold",
      errorMessage: `BASE の価格が ¥${listing!.lastSyncedPriceJpy!.toLocaleString("ja-JP")} から ¥${product.priceJpy.toLocaleString("ja-JP")} に大きく変わったので、eBay の価格は変えていません。`,
      payload: { fromJpy: listing!.lastSyncedPriceJpy, toJpy: product.priceJpy },
    });
  }

  // 価格変更 lifecycle stage (commercial-features round, item #4) -- its own distinct audit
  // event, separate from the generic "ebay_listing_updated" below, so a price change is
  // queryable on its own rather than buried in every update (most updates aren't price
  // changes at all -- a title/quantity/condition edit with no price movement shouldn't read
  // as one). Only recorded once the update above has actually succeeded.
  if (!priceHeld && listing?.lastSyncedPriceJpy != null && listing.lastSyncedPriceJpy !== product.priceJpy) {
    await recordAuditLog(db, {
      tenantId,
      actor: "system:ebay-sync-worker",
      action: "product_price_changed",
      entityType: "product",
      entityId: productId,
      before: { priceJpy: listing.lastSyncedPriceJpy },
      after: { priceJpy: product.priceJpy },
    });
  }

  await recordAuditLog(db, {
    tenantId,
    actor: "system:ebay-sync-worker",
    action: "ebay_listing_updated",
    entityType: "product",
    entityId: productId,
  });
}
