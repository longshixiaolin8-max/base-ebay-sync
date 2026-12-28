import { createHash } from "node:crypto";
import { BaseAdapter } from "@ai-ec/adapter-base";
import { continueProductPhotos, editProductPhotos, validatePhotoOrderEdit } from "./product-photos.js";
import type { PhotoReorderDeps } from "./base-photo-reorder.js";
import { addProductPhoto, ebayPhotoFailure, productPhotoSlots, type PhotoAddDeps } from "./product-photo-add.js";
import { movePhotosOffEbaySandbox, type SandboxPhotoDeps } from "./sandbox-photos.js";
import { type EbayInventoryLocationAddress, isPublishableAddress, isPublishableLocation } from "@ai-ec/adapter-ebay";
import {
  AiCapacityError,
  analyzeProductPhotos,
  generateSnsScript,
  meterModelClient,
  PhotoAnalysisValidationError,
  type PhotoAnalysisInput,
  suggestStaleProductImprovement,
} from "@ai-ec/ai";
import { ProductPhotoDraftError, productPhotoDraftInput } from "./product-photo-draft.js";
import { addProductToBase, addProductToEbay, CrossListError } from "./cross-list.js";
import { boundedDashboardLimit } from "./query-limits.js";
import { editStock, validateStockEdit } from "./product-stock.js";
import { orderRange } from "./order-range.js";
import { declineRestock, orderRestockState, restockOrder } from "./order-restock.js";
import { changeLiveDetails, DetailsRefused, planAspects, saveAspects, saveCondition } from "./live-details.js";
import { pushTrackingToEbay } from "./order-tracking.js";
import { MarketPriceError, marketPrices, type MarketSearchPort } from "./market-prices.js";
import { ebaySiteListings } from "./ebay-site-listings.js";
import { linkEbayListing, unmanagedListings } from "./link-ebay-listing.js";
import { EBAY_STOCK_STATUS, EbayStockError, type EbayStockPort, ebayStockState, matchEbayStock, matchStockAfterLink } from "./ebay-stock.js";
import { sendWatcherOffer, WATCHER_OFFER_STATUS, WatcherOfferError, type WatcherOfferPort, watcherOfferState } from "./watcher-offer.js";
import { RETRY_ERROR_STATUS, retryFailedSyncJob, retrySyncError } from "./retry-job.js";
import { editProduct, isEbayPublished, ProductEditError, restoreProductChange, retryProductChange, validateProductEdit, type ProductEditDeps } from "./product-edit.js";
import {
  discardListing,
  NewListingError,
  answerEbayQuestions,
  checkListingForEbay,
  ebaySourceOfListing,
  newListingPhotoSlots,
  newListingView,
  photoDraftInput,
  photoDraftView,
  publishNewListing,
  saveNewListing,
  startNewListing,
  validateNewListingPatch,
  type BaseShop,
  type NewListingDeps,
} from "./new-listing.js";
import {
  applyLayout,
  getLayout,
  isTemplateRow,
  layoutFromPasted,
  layoutProposals,
  learnLayoutFromShop,
  removeLayout,
  removeTemplate,
  saveLayout,
  saveTemplate,
  suggestBaseTemplate,
  suggestEbayTemplate,
  TemplateError,
  templateView,
  validateTemplateInput,
} from "./templates.js";
import {
  applyStandardAspectFallbacks,
  autoPublishReadiness,
  type ItemAspectSpec,
  mergeMerchantAspects,
  validateMerchantAspects,
  AutoPublishPolicy,
  ChannelType,
  IMPLEMENTED_CHANNELS,
  assessCustomsRisk,
  assessDdpRequirement,
  classifyStaleness,
  countsAsSale,
  isCostMissing,
  isPriceMissing,
  daysWithoutSale,
  computeDynamicPrice,
  computeLearnedTargetMargin,
  DEFAULT_SHIPPING_USD,
  DEFAULT_TARGET_MARGIN_RATIO,
  draftConfidenceScore,
  ebayImagePlan,
  ebayImagePlanNote,
  findMissingRequiredAspects,
  otherProductNames,
  toEbayCarrierCode,
  toEbayTrackingNumber,
  oldValuesInText,
  withoutKeywordLinesHtml,
  getPlanLimits,
  autoPublishLimit,
  EBAY_FREE_LISTINGS_PER_MONTH,
  EBAY_INSERTION_FEE_USD_CENTS,
  listingFeeAskedAbout,
  ItemCondition,
  OrderStatus,
  PLAN_LIMITS,
  ScalingPolicy,
  draftBasisForNewPrice,
  draftFreshness,
  draftPriceCents,
  upgradeOptions,
  businessNumbers,
  ProductStatus,
  RULE_GAP_LABELS,
  type RuleGap,
  BASE_SALE_REASON_LABELS,
  baseSaleProfit,
  buyerShippingOf,
  computePriceBands,
  isFxQuoteFresh,
  PRICE_HOLD_LABELS,
  profitAtPrice,
  ProfitPolicy,
  DAY_MS,
  jstDate,
  matchesSearch,
  parseJstDate,
  parsePublishAt,
  searchWords,
  startOfJstDay,
  startOfJstMonth,
  readEmailAddress,
} from "@ai-ec/core";
import {
  clearAutoReprice,
  detectPriceAnomaly,
  priceSwingToAsk,
  listProductCandidates,
  openShortages,
  productSlots,
  setCandidatePinned,
  setProductSelectionMode,
  unimportProduct,
  getTodaySummary,
  getPricingDefaults,
  getProfitPolicy,
  saveEbayBuyerShipping,
  getRepricesToday,
  loadGuardProduct,
  setProfitPolicy,
  activeBasePhotoReorder,
  aiListingDraft,
  aspectSpecsCacheKey,
  listListingHolds,
  listScheduledRuns,
  readTaxonomyCache,
  setMerchantAspects,
  applyReconstructedInventory,
  auditLog,
  getAutoPublishPolicy,
  getAutoPublishedToday,
  getScalingHistory,
  getScalingPolicy,
  getServiceState,
  setScalingPolicy,
  setAutoPublishPolicy,
  channelListings,
  computeChannelSyncState,
  computeDynamicSafetyStock,
  computeSyncConfidence,
  countChannelListingsByStatus,
  archiveProduct,
  countManagedProducts,
  getNewListing,
  hasListingTemplate,
  listListingTemplates,
  listNewListings,
  unarchiveProduct,
  countProductsByStatus,
  countWaitingForApproval,
  DEFAULT_NOTIFICATION_PREFERENCES,
  DdpConfirmationRequiredError,
  deletePendingTenant,
  finalizeOrderProfit,
  OrderPriceUnknownError,
  findStaleProducts,
  lastSaleDates,
  closeSyncError,
  getShopHealth,
  isMalformedId,
  NotFoundError,
  listShopAuditLog,
  searchCondition,
  getSyncError,
  listCommerceProducts,
  listSyncErrors,
  orderStatusCondition,
  getInventoryBreakdown,
  listCatalogProducts,
  getInventoryTotals,
  getLatestSyncedAt,
  getLiveOrderProfit,
  getAiUsage,
  getMonthlyEbaySyncCount,
  getMonthlyPhotoUploadCount,
  getSnsContent,
  effectiveBillingStatus,
  getTenantBillingStatus,
  getTenantMarginHistory,
  InvalidOrderTransitionError,
  setEbayOrderTracking,
  setOrderCost,
  approvedContentKey,
  contentToApprove,
  cancelScheduledPublish,
  scheduledPublishes,
  schedulePublish,
  inventoryMaster,
  listOrdersForProduct,
  listTenantsOpsSummary,
  markSnsStatus,
  oauthConnections,
  orders,
  OrderStatusConflictError,
  predictStockoutRisk,
  listingHolds,
  productMaster,
  PROFIT_AFFECTING_EXTRA_KEYS,
  reconstructInventory,
  resolveNotificationPreferences,
  setPendingTenantStripeCustomerId,
  syncErrors,
  syncJobs,
  tenants,
  traceSyncHistory,
  transitionOrderStatus,
  type Database,
  listProductChanges,
  isUndefinedTable,
  upsertSnsScript,
  replaceAppProductImages,
} from "@ai-ec/db";
import {
  baseQuotaScope,
  checkBaseItemForEbay,
  checkConditionForCategory,
  hasSubrequestBudget,
  resolveOutdatedPhotoErrors,
  runWithApiQuota,
  supabasePhotoStorage,
  supabasePhotoCopies,
  PHOTO_COPY_MAX_BYTES,
  hasAppCredentials,
  admitAiProcessing,
  aiCapacityMessage,
  aiRefusalMessage,
  createPlatformAiClient,
  releaseAiProcessing,
  settleAiCalls,
  createEbayAdapter,
  createShopifyAdapter,
  createStripeClient,
  deleteOAuthConnectionsForTenant,
  deleteTenantUser,
  enqueue,
  fetchFxRate,
  getFxQuote,
  getAppCredentials,
  getDb,
  isEmailReady,
  getQueueUrls,
  getValidAccessToken,
  listConnectedAccountIds,
  normalizeShopDomain,
  recordAuditLog,
  refreshEbayBuyerShipping,
  recordSyncError,
  requireCloudFrontOrigin,
  emitSecurityDenialMetric,
  requireEnv,
  resolvePlanPriceIds,
  sendEmail,
  signState,
  signWebhookDestinationToken,
  verifyBearerToken,
  type CallerRefusedError,
  type EbayAppCredentials,
  type ShopifyAppCredentials,
  type StripeAppCredentials,
  checkEbayReadiness,
  createTaxonomyClient,
  memoizedLearned,
  newRuleRunStats,
} from "@ai-ec/lambda-shared";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";

const USD_PER_JPY_FALLBACK = 0.0067;

async function currentFxRate(): Promise<number> {
  try {
    return (await fetchFxRate()).fxRateUsdPerJpy;
  } catch {
    return USD_PER_JPY_FALLBACK;
  }
}

/**
 * 価格設定タブのテナント全体デフォルト(defaultShippingCostJpyIntl/defaultTargetMarginBasisPoints)
 * を、この基盤自体のハードコード済みフォールバック(DEFAULT_SHIPPING_USD/DEFAULT_TARGET_
 * MARGIN_RATIO)より優先する。商品ごとの上書き(product_master)はこの関数を呼ぶ側で既に
 * 最優先されており、ここは「商品側に値がない場合の次点」を解決するだけ。海外(intl)配送
 * デフォルトのみ使う -- eBay向けの価格計算(USD建て)にのみ関係するため、国内(domestic)
 * 送料は無関係。
 */
async function resolveTenantPricingDefaults(
  db: Database,
  tenantId: string,
  usdPerJpy: number,
): Promise<{ shippingUsd: number; targetMarginRatio: number; hasExplicitTenantDefault: boolean }> {
  const shop = await getPricingDefaults(db, tenantId);
  return {
    shippingUsd: shop.intlShippingJpy !== null ? shop.intlShippingJpy * usdPerJpy : DEFAULT_SHIPPING_USD,
    targetMarginRatio: shop.markupBps !== null ? shop.markupBps / 10000 : DEFAULT_TARGET_MARGIN_RATIO,
    hasExplicitTenantDefault: shop.markupBps !== null,
  };
}

/**
 * Replaces the flat DEFAULT_TARGET_MARGIN_RATIO fallback (packages/core/src/margin-
 * learning.ts's computeLearnedTargetMargin) with a margin personalized to this tenant's own
 * realized sales history, nudged by this specific product's staleness/demand signal. Only
 * ever reached as the LAST resort: a product's own per-product override and a tenant's own
 * explicitly configured default (both deliberate choices made via the settings/pricing-
 * config UI) always win outright before this function is even called -- see both call sites
 * below, which only call this when `hasExplicitTenantDefault` is false.
 */
async function resolveLearnedMarginRatio(
  db: Database,
  tenantId: string,
  product: { id: string; createdAt: Date },
  usdPerJpy: number,
): Promise<{ targetMarginRatio: number; baselineSource: string; adjustmentReason: string }> {
  const [marginHistory, stockoutRisk, lastSale] = await Promise.all([
    getTenantMarginHistory(db, tenantId, usdPerJpy),
    predictStockoutRisk(db, tenantId, product.id),
    lastSaleDates(db, tenantId, [product.id]),
  ]);
  const learned = computeLearnedTargetMargin({
    historicalAvgMarginRatio: marginHistory.avgMarkupRatio,
    sampleSize: marginHistory.sampleSize,
    fallbackMarginRatio: DEFAULT_TARGET_MARGIN_RATIO,
    staleness: classifyStaleness(daysWithoutSale(product.createdAt, lastSale.get(product.id) ?? null, new Date())),
    highDemand: stockoutRisk.highRisk,
  });
  return { targetMarginRatio: learned.targetMarginRatio, baselineSource: learned.baselineSource, adjustmentReason: learned.adjustmentReason };
}

/** The tenant's connected BASE shop and a token for it, or null when BASE is not connected. */
async function connectBase(db: Database, tenantId: string): Promise<{ adapter: BaseAdapter; accessToken: string; quotaScope: string } | null> {
  const [accountId] = await listConnectedAccountIds(db, tenantId, "base");
  if (!accountId) return null;
  const creds = await getAppCredentials<{ clientId: string; clientSecret: string }>("base");
  const adapter = new BaseAdapter(creds);
  const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
  return { adapter, accessToken, quotaScope: baseQuotaScope(accountId) };
}

/** The first price settings of a shop: what its eBay shipping setting charges buyers is part of the price. */
async function readBuyerShipping(db: Database, tenantId: string): Promise<void> {
  try {
    const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
    if (!accountId) return;
    const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
    await refreshEbayBuyerShipping(db, tenantId, adapter, await getValidAccessToken(db, tenantId, adapter, accountId));
  } catch (err) {
    // The settings are saved all the same; it is read again at the next chance, always before a listing.
    console.warn("ebay shipping setting not read", { tenantId, message: (err as Error).message.slice(0, 200) });
  }
}

/**
 * Runs a seller's own BASE calls (edits, new listings) counted on the shop's API quota, with
 * the whole of what is left (share 1): background work already keeps its own margin below the
 * limit, so a seller's action is refused only when the shop's quota itself is spent.
 */
async function withBaseQuota<T>(db: Database, quotaScope: string, fn: () => Promise<T>): Promise<T> {
  const run = await runWithApiQuota(db, quotaScope, fn, { share: 1 });
  if (!run.ran) throw new BaseQuotaSpentError();
  return run.value;
}

class BaseQuotaSpentError extends Error {
  constructor() {
    super("BASE API の1時間あたりの利用上限に達しました。毎時0分に回復するので、そのあとでもう一度お試しください。");
    this.name = "BaseQuotaSpentError";
  }
}

/** What movePhotosOffEbaySandbox reads and writes for one product. */
function sandboxPhotoDeps(db: Database, tenantId: string, productId: string): SandboxPhotoDeps {
  return {
    ebaySandbox: () => ebayIsSandbox(),
    product: async () => {
      const [row] = await db
        .select({ sku: productMaster.sku, images: productMaster.images })
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
        .limit(1);
      return row ?? null;
    },
    baseItemId: async () => {
      const [row] = await db
        .select({ externalId: channelListings.externalId })
        .from(channelListings)
        .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "base")))
        .limit(1);
      return row?.externalId ?? null;
    },
    baseImages: async (itemId) => {
      const base = await connectBase(db, tenantId);
      if (!base) return null;
      const item = await withBaseQuota(db, base.quotaScope, () => base.adapter.getProduct(base.accessToken, itemId));
      return item ? item.images : null;
    },
    replace: (expected, next) => replaceAppProductImages(db, tenantId, productId, expected, next),
  };
}

/**
 * What an admin-screen product edit needs: the tenant's BASE shop (connected on first use, so
 * an English-only edit never touches BASE) and the eBay sync queue.
 */
function productEditDeps(db: Database, tenantId: string, actor: string): ProductEditDeps {
  return {
    db,
    tenantId,
    actor,
    baseItem: async (itemId) => {
      const base = await connectBase(db, tenantId);
      if (!base) return null;
      const { adapter, accessToken, quotaScope } = base;
      return {
        getItem: () => withBaseQuota(db, quotaScope, () => adapter.getProduct(accessToken, itemId)),
        editItem: (fields) => withBaseQuota(db, quotaScope, () => adapter.editItem(accessToken, itemId, fields)),
        setStock: (stock) => withBaseQuota(db, quotaScope, () => adapter.setInventory(accessToken, itemId, stock)),
      };
    },
    enqueueEbayUpdate: async (productId, changeId) => {
      // One job per edit: a later edit is never dropped as a duplicate of an earlier one.
      const dedupeKey = changeId
        ? `${tenantId}:ebay-update:${productId}:change-${changeId}`
        : `${tenantId}:ebay-update:${productId}:edit-${Date.now()}`;
      await enqueue(getQueueUrls().ebaySync, { type: "ebay_update", tenantId, productId, ...(changeId ? { changeId } : {}) }, dedupeKey);
    },
    recheckHold: async (productId) => {
      const retry = new Date().toISOString();
      await enqueue(getQueueUrls().aiGenerate, { type: "ai_generate", tenantId, productId, retry }, `${tenantId}:ai-generate:${productId}:retry:${retry}`);
    },
    redraft: async (productId) => {
      const retry = `edit:${new Date().toISOString()}`;
      await enqueue(getQueueUrls().aiGenerate, { type: "ai_generate", tenantId, productId, retry, reviewFirst: true }, `${tenantId}:ai-generate:${productId}:${retry}`);
    },
  };
}

/** Photo reorders: the edit dependencies plus BASE's photo calls, the copy storage and the call allowance. */
function photoReorderDeps(db: Database, tenantId: string, actor: string): PhotoReorderDeps {
  return {
    ...productEditDeps(db, tenantId, actor),
    basePhotos: async () => {
      const base = await connectBase(db, tenantId);
      if (!base) return null;
      const { adapter, accessToken, quotaScope } = base;
      return {
        read: (itemId) => withBaseQuota(db, quotaScope, () => adapter.getItemWithImageSlots(accessToken, itemId)),
        deleteImage: (itemId, no) => withBaseQuota(db, quotaScope, () => adapter.deleteImage(accessToken, itemId, no)),
        addImage: (itemId, no, url) => withBaseQuota(db, quotaScope, () => adapter.addImageToSlot(accessToken, itemId, no, url)),
      };
    },
    copies: supabasePhotoCopies(),
    fetchPhoto: async (url) => {
      if (!/^https:\/\//.test(url)) throw new Error("写真の場所が正しくありません。");
      const res = await fetch(url);
      if (!res.ok) throw new Error(`写真を読み込めませんでした(${res.status})。`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > PHOTO_COPY_MAX_BYTES) throw new Error("写真が大きすぎて控えを作れませんでした。");
      return bytes;
    },
    canCall: (n) => hasSubrequestBudget(n),
  };
}

/** V2 写真の追加 (see product-photo-add.ts). */
function photoAddDeps(db: Database, tenantId: string, actor: string): PhotoAddDeps {
  return {
    ...productEditDeps(db, tenantId, actor),
    basePhotos: photoReorderDeps(db, tenantId, actor).basePhotos,
    storage: supabasePhotoStorage(),
    uploadToEbay: async (bytes) => {
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return null;
      try {
        const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
        const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
        return (await adapter.uploadImage(accessToken, bytes, "image/jpeg", "photo.jpg")).imageUrl;
      } catch (err) {
        throw new ProductEditError("photo_not_added", ebayPhotoFailure(err));
      }
    },
  };
}

/**
 * 写真から下書き: one AI call on photos the caller chose (its own storage links, or the product's
 * public BASE photos), within the plan's AI allowance. The answer is shown, never saved: the
 * seller decides what of it to use. Shared by the listing screen and the product page.
 */
async function photoDraftResponse(
  db: Database,
  tenantId: string,
  input: PhotoAnalysisInput,
  audit: { actor: string; entityType: "new_listing" | "product"; entityId: string },
): Promise<APIGatewayProxyResultV2> {
  if ((await getServiceState(db)).serviceMode === "protect") return json(503, AI_PAUSED_BODY);
  const draftBilling = await getTenantBillingStatus(db, tenantId);
  const draftPlan = draftBilling?.plan ?? "standard";
  let draftClient;
  try {
    // Makes no call: only fails when no AI key is configured (nothing is reserved then).
    draftClient = createPlatformAiClient(db, process.env, draftPlan, "photo");
  } catch {
    return json(503, {
      error: "ai_not_configured",
      message: "写真から下書きを作る機能は準備中です。商品名と説明はそのまま入力して出品できます。",
    });
  }
  const admission = await admitAiProcessing(db, tenantId, draftPlan, process.env);
  if (!admission.ok) {
    return json(429, { error: "ai_quota_exceeded", reason: admission.reason, message: aiRefusalMessage(admission.reason) });
  }
  let result;
  try {
    const metered = meterModelClient(draftClient);
    result = await analyzeProductPhotos(metered.client, input);
    await settleAiCalls(db, admission.reservation, metered.calls, process.env);
  } catch (err) {
    await releaseAiProcessing(db, admission.reservation);
    if (err instanceof AiCapacityError) return aiCapacityResponse(err);
    if (err instanceof PhotoAnalysisValidationError) {
      return json(502, { error: "ai_unreadable", message: "AIの答えを読み取れませんでした。もう一度押してください(回数は減りません)。" });
    }
    throw err;
  }
  await recordAuditLog(db, { tenantId, actor: audit.actor, action: "listing_photo_draft_made", entityType: audit.entityType, entityId: audit.entityId });
  return json(200, { draft: photoDraftView(result) });
}

/** What listing a new item from the admin screen needs (see new-listing.ts). */
function newListingDeps(db: Database, tenantId: string): NewListingDeps {
  return {
    db,
    tenantId,
    storage: supabasePhotoStorage(),
    withBase: async (fn) => {
      const base = await connectBase(db, tenantId);
      if (!base) throw new NewListingError("base_not_connected", "BASE が接続されていません。設定から BASE を接続してください。");
      const { adapter, accessToken, quotaScope } = base;
      const shop: BaseShop = {
        addItem: (fields) => adapter.addItem(accessToken, fields),
        addImage: (itemId, imageNo, url) => adapter.addImage(accessToken, itemId, imageNo, url),
        showItem: (itemId, stock) => adapter.editItem(accessToken, itemId, { visible: 1, ...(stock !== undefined ? { stock } : {}) }),
        findItemIdByIdentifier: (identifier) => adapter.findItemIdByIdentifier(accessToken, identifier),
        getItem: (itemId) => adapter.getProduct(accessToken, itemId),
      };
      try {
        return await withBaseQuota(db, quotaScope, () => fn(shop));
      } catch (err) {
        if (err instanceof BaseQuotaSpentError) throw new NewListingError("base_quota", err.message);
        throw err;
      }
    },
    withEbay: async (fn) => {
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) throw new NewListingError("ebay_not_connected", "eBay が接続されていません。設定から eBay を接続してください。");
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      return fn({ uploadImage: async (image, mimeType, fileName) => (await adapter.uploadImage(accessToken, image, mimeType, fileName)).imageUrl });
    },
    ebayConnected: async () => (await listConnectedAccountIds(db, tenantId, "ebay")).length > 0,
    canCall: (n) => hasSubrequestBudget(n),
    ebayReadiness: async (listing) => {
      // The same inputs the eBay draft step will use (its estimate setting included).
      const estimate = (await getAutoPublishPolicy(db, tenantId).catch(() => null))?.estimateRequiredAspects === true;
      const deps = { taxonomy: await createTaxonomyClient(), learned: memoizedLearned(db), stats: newRuleRunStats() };
      return checkEbayReadiness(db, tenantId, ebaySourceOfListing(listing, estimate), deps);
    },
  };
}

function newListingErrorResponse(err: NewListingError): APIGatewayProxyResultV2 {
  const status =
    err.code === "not_found"
      ? 404
      : err.code === "invalid"
        ? 400
        : err.code === "base_quota"
          ? 429
          : err.code === "base_failed" || err.code === "ebay_failed"
            ? 502
            : 409;
  return json(status, { error: err.code, message: err.message, ...(err.problems.length ? { problems: err.problems } : {}) });
}

function productEditErrorResponse(err: ProductEditError | BaseQuotaSpentError): APIGatewayProxyResultV2 {
  if (err instanceof BaseQuotaSpentError) return json(429, { error: "base_quota", message: err.message });
  const status = err.code === "product_not_found" || err.code === "change_not_found" ? 404 : err.code === "invalid_edit" ? 400 : 409;
  return json(status, { error: err.code, message: err.message });
}

function json(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export class MissingTenantClaimError extends Error {
  constructor() {
    super("Request is missing a verified tenant_id claim");
    this.name = "MissingTenantClaimError";
  }
}

// Per-invocation only -- keyed by the event object itself (a fresh object every call, never
// shared across concurrent or sequential invocations), so this can never leak one request's
// identity into another's. Populated once by verifyAndCacheIdentity below, at the very top
// of handler(), before any route dispatch runs.
const identityByEvent = new WeakMap<APIGatewayProxyEventV2, { tenantId: string; actor: string }>();

/**
 * Verifies the request's bearer access token against Supabase Auth (replacing what API
 * Gateway's HttpJwtAuthorizer + Cognito used to do upstream of this Lambda), and caches the
 * result for this one event so actorFromEvent below stays a cheap, synchronous read
 * everywhere else in this file. Fails closed -- never falls back to any default tenant: a
 * token that is not accepted (CallerRefusedError) or a user with no tenant_id in app_metadata
 * (MissingTenantClaimError) can never silently act as a different tenant.
 */
async function verifyAndCacheIdentity(event: APIGatewayProxyEventV2): Promise<string> {
  const identity = await verifyBearerToken(event.headers?.["authorization"] ?? event.headers?.["Authorization"]);
  const tenantId = identity.tenantId;
  const actor = identity.email || "unknown-admin";
  if (!tenantId) {
    emitSecurityDenialMetric("tenant_claim_missing");
    throw new MissingTenantClaimError();
  }
  identityByEvent.set(event, { tenantId, actor });
  return tenantId;
}

/** Identity of the signed-in admin operator, from the Supabase-verified identity cached by
 *  verifyAndCacheIdentity at the top of handler(). */
function actorFromEvent(event: APIGatewayProxyEventV2): string {
  return identityByEvent.get(event)?.actor ?? "unknown-admin";
}

/**
 * Gates every "/admin/ops/*" route (the platform operator's own cross-tenant dashboard) --
 * unlike every other route in this file, these act on a tenantId taken from the URL path,
 * not the caller's own `custom:tenant_id` claim, so the normal per-tenant isolation that
 * claim provides doesn't apply here at all. OPERATOR_EMAIL is only ever set (see
 * infra/lib/lambda-stack.ts) once PlatformConfig.operatorEmail is configured; left unset,
 * every "/admin/ops/*" call 403s for everyone, fail-closed rather than fail-open.
 */
/** V14.1 protect mode: optional paid AI work waits; the merchant's existing listings keep
 *  syncing. The reason (which can involve money) stays on the operator dashboard. */
const AI_PAUSED_BODY = {
  error: "ai_paused",
  message: "ただいまAI機能を一時停止しています。在庫・注文の同期は通常どおり動いています。時間をおいて再度お試しください。",
};

/** The shared free AI pool is momentarily busy (retry in a minute) or spent for the Pacific
 *  day. Free-plan tenants never fall back to the paid key, so they wait; the reservation has
 *  already been released, so the wait costs no quota. */
function aiCapacityResponse(err: AiCapacityError): APIGatewayProxyResultV2 {
  const message =
    err.reason === "busy"
      ? "AIが混み合っています。1分ほどおいて再度お試しください。在庫・注文の同期は止まりません。"
      : aiCapacityMessage(err.retryAt);
  return json(429, { error: "ai_capacity", reason: err.reason, retryAt: err.retryAt.toISOString(), message });
}

function requireOperator(event: APIGatewayProxyEventV2): APIGatewayProxyResultV2 | undefined {
  const operatorEmail = process.env.OPERATOR_EMAIL;
  if (!operatorEmail || actorFromEvent(event) !== operatorEmail) {
    emitSecurityDenialMetric("operator_access_denied");
    return json(403, { error: "not_authorized" });
  }
  return undefined;
}

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}

const INVALID_AMOUNT = { error: "invalid_amount", message: "数字を正しく読み取れませんでした。0以上の数字で入れてください。" };
const NOTHING_TO_CHANGE = { error: "nothing_to_change", message: "変える内容がありません。" };

/** An amount from the seller in the unit it is stored in (times `scale`, whole): null clears it,
 *  undefined when it is no amount (a text, a minus, too large for the column). */
function amountOrNull(value: unknown, scale = 1): number | null | undefined {
  if (value === null) return null;
  const amount = typeof value === "number" ? Math.round(value * scale) : NaN;
  return amount >= 0 && amount <= 2_000_000_000 ? amount : undefined;
}

/** In %, one decimal. Null when there is nothing to compare with: nothing before, or a loss (from -1,000 to 500 would read as -150%). */
function pctChange(current: number, previous: number): number | null {
  if (current === previous) return 0;
  return previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;
}

/** Stripe requires a subscription's trial_end to be at least 48 hours out; an hour of slack
 *  keeps a request that takes a moment to reach Stripe from being rejected. */
const MIN_STRIPE_TRIAL_MS = 49 * 60 * 60 * 1000;

/**
 * Trial terms for a subscription started from the billing page:
 *   - legacy 'pending_payment' tenant (signed up before the card-free trial existed): the
 *     original 30-day trial, as before;
 *   - 'trialing' tenant subscribing before its trial ends: no charge until the trial it
 *     already has ends (never less than Stripe's 48h minimum), so paying early forfeits
 *     nothing;
 *   - trial already over: no trial at all, the first payment is taken immediately.
 */
/** Environment variables an OAuth connect for `channel` needs that are not set. */
/** Whether this service's eBay keys point at eBay's Sandbox. False when eBay is not set up. */
async function ebayIsSandbox(): Promise<boolean> {
  try {
    return Boolean((await getAppCredentials<EbayAppCredentials>("ebay")).sandbox);
  } catch {
    return false;
  }
}

export function missingChannelConfig(channel: string, env: Record<string, string | undefined> = process.env): string[] {
  const missing = hasAppCredentials(channel, env, "clientId") ? [] : [`${channel.toUpperCase()}_APP_CREDENTIALS`];
  const urls: string[] = [];
  if (channel === "base") urls.push("BASE_OAUTH_REDIRECT_URI");
  if (channel === "shopify") urls.push("SHOPIFY_OAUTH_REDIRECT_URI");
  return [...missing, ...urls.filter((name) => !env[name]?.trim())];
}

/** Stripe's subscription states that charge, or will: another one beside it is a double charge. */
const LIVE_SUBSCRIPTION = new Set(["active", "trialing", "past_due", "unpaid", "paused"]);

/** Far above any listing here, and within what the column holds. */
const MAX_PRICE_USD_CENTS = 100_000_000;

export function checkoutTrialData(
  billing: { status: string; trialEndsAt: Date | null },
  now: Date = new Date(),
): { trial_period_days: number } | { trial_end: number } | undefined {
  if (billing.status === "pending_payment") return { trial_period_days: 30 };
  if (billing.status === "trialing" && billing.trialEndsAt && billing.trialEndsAt.getTime() > now.getTime()) {
    const trialEndMs = Math.max(billing.trialEndsAt.getTime(), now.getTime() + MIN_STRIPE_TRIAL_MS);
    return { trial_end: Math.floor(trialEndMs / 1000) };
  }
  return undefined;
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const cloudFrontRejection = requireCloudFrontOrigin(event);
  if (cloudFrontRejection) return cloudFrontRejection;

  const db = getDb();
  const method = event.requestContext.http.method;
  const path = event.rawPath;

  try {
    const tenantId = await verifyAndCacheIdentity(event);

    // Phase 2 of the SaaS conversion ("self-service signup + Stripe test-mode billing").
    // A tenant created via /signup starts 'pending_payment' and only becomes usable once
    // the Stripe webhook confirms a completed checkout -- every other route is gated on
    // that, except the two billing routes themselves (an inactive tenant must still be
    // able to see *why* it's blocked and fix it via the Stripe portal). The existing real
    // tenant is unaffected: its status is 'active' from the migration's column default.
    //
    // 'canceled_grace' (added for the post-cancellation data-egress gap identified in the
    // commercial-readiness audit) is a narrower carve-out than the exemption above: rather
    // than blocking every route, a tenant in that state keeps read-only (GET) access to its
    // own data -- including every CSV export, which is built client-side from these same
    // GET responses -- until gracePeriodEndsAt, so canceling never locks a store out of its
    // own data with zero notice. Any write (POST/PUT/DELETE) still 402s immediately.
    const billingExemptRoutes = new Set([
      "GET /admin/billing/status",
      "POST /admin/billing/portal-session",
      "POST /admin/billing/checkout-session",
    ]);
    // The operator dashboard ("/admin/ops/*") acts across every tenant, not just the
    // caller's own -- its own tenant's billing state (the caller is almost always the
    // platform operator's own tenant, incidental to this feature) has no bearing on whether
    // ops access to OTHER tenants' data should work. requireOperator() below is this route
    // family's real gate.
    if (!billingExemptRoutes.has(`${method} ${path}`) && !path.startsWith("/admin/ops/")) {
      const billing = await getTenantBillingStatus(db, tenantId);
      const status = billing ? effectiveBillingStatus(billing) : "unknown";
      const inGracePeriod =
        billing?.status === "canceled_grace" && !!billing.gracePeriodEndsAt && billing.gracePeriodEndsAt.getTime() > Date.now();
      // A card-free trial ('trialing' until trialEndsAt) has full access; once it ends
      // (effective status 'trial_expired') everything but the billing routes 402s until
      // the tenant subscribes.
      const allowed = status === "active" || status === "trialing" || (inGracePeriod && method === "GET");
      if (!allowed) {
        return json(402, {
          error: "billing_inactive",
          status,
          gracePeriodEndsAt: billing?.gracePeriodEndsAt?.toISOString() ?? null,
          trialEndsAt: billing?.trialEndsAt?.toISOString() ?? null,
        });
      }
    }

    // Every body is JSON: refuse one that is not here, before any route reads it.
    if (event.body && !isJsonObject(event.body)) return json(400, { error: "invalid_json" });

    if (method === "GET" && path === "/admin/billing/status") {
      const billing = await getTenantBillingStatus(db, tenantId);
      if (!billing) return json(404, { error: "not_found" });
      // This route is billing-exempt and checked on every page load (see
      // useRequireAuth), so a missing/not-yet-configured Stripe secret must never fail
      // it -- only the "デモ契約" badge hint is at stake. Absent real credentials is
      // itself not live billing, so treat that failure as testMode.
      let testMode = true;
      try {
        const creds = await getAppCredentials<StripeAppCredentials>("stripe");
        // Real signal, not a guess: Stripe secret keys are prefixed sk_test_/sk_live_ by
        // Stripe itself. Lets the UI show a "デモ契約" badge only when this tenant's
        // billing is genuinely running against Stripe's test mode, never unconditionally.
        testMode = creds.secretKey.startsWith("sk_test_");
      } catch {
        // Stripe secret not yet configured with real credentials -- fall through with
        // the safe default above.
      }
      return json(200, {
        plan: billing.plan,
        status: effectiveBillingStatus(billing),
        testMode,
        gracePeriodEndsAt: billing.gracePeriodEndsAt?.toISOString() ?? null,
        trialEndsAt: billing.trialEndsAt?.toISOString() ?? null,
      });
    }

    if (method === "POST" && path === "/admin/billing/checkout-session") {
      const billing = await getTenantBillingStatus(db, tenantId);
      if (!billing) return json(404, { error: "not_found" });
      // Never paid, or cancelled and coming back. Everyone else has a subscription to manage.
      if (!["pending_payment", "trialing", "canceled_grace", "canceled"].includes(billing.status)) {
        return json(409, { error: "checkout_not_required", status: billing.status });
      }

      const creds = await getAppCredentials<StripeAppCredentials>("stripe");
      if (process.env.PLATFORM_ENV === "prod" && !creds.secretKey.startsWith("sk_live_")) {
        return json(503, { error: "billing_not_live" });
      }
      const stripe = createStripeClient(creds);

      // Multi-tier commercial launch: an optional plan choice. Falls back to this tenant's
      // own stored plan (tenants.plan -- set at signup time from the originally selected
      // tier, see signup's confirmSignup/createPendingTenant) rather than hardcoding
      // "standard", so a tenant resuming payment here after their initial Stripe Checkout
      // Session creation failed (and whose frontend call sends no plan body at all) gets
      // checked out for the tier they actually picked, not silently downgraded to Standard.
      // Only a real PLAN_LIMITS entry is ever accepted -- an unrecognized name would
      // otherwise resolve (via resolvePlanPriceIds's own fallback) to "standard"'s price
      // while the tenant believes they're buying something else, a real-money mismatch
      // worth rejecting outright rather than silently defaulting.
      const requestedPlan = (JSON.parse(event.body ?? "{}") as { plan?: string }).plan ?? billing.plan;
      if (!(requestedPlan in PLAN_LIMITS)) return json(400, { error: "unknown_plan", plan: requestedPlan });
      const priceId = resolvePlanPriceIds(creds)[requestedPlan];
      if (!priceId) return json(409, { error: "plan_not_available", plan: requestedPlan });

      let customerId = billing.stripeCustomerId;
      // Two payment pages open at once (two tabs, a phone and a PC) would each start a
      // subscription and charge the shop twice. Older pages are closed first, so none of them
      // can still be paid after the check for a subscription.
      if (customerId) {
        const open = await stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 100 });
        for (const s of open.data) {
          // Refused when it was paid or ran out this very moment; the check below sees a paid one.
          await stripe.checkout.sessions.expire(s.id).catch((err: unknown) => console.warn("checkout session not closed", (err as Error).message));
        }
        const subscriptions = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 });
        if (subscriptions.data.some((s) => LIVE_SUBSCRIPTION.has(s.status))) return json(409, { error: "already_subscribed" });
      }
      if (!customerId) {
        const [tenant] = await db
          .select({ contactEmail: tenants.contactEmail })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1);
        if (!tenant?.contactEmail) return json(409, { error: "billing_email_missing" });
        // The key makes two requests at once get one and the same customer.
        const customer = await stripe.customers.create(
          { email: tenant.contactEmail, metadata: { tenantId } },
          { idempotencyKey: `customer-${createHash("sha256").update(`${tenantId}:${tenant.contactEmail}`).digest("hex")}` },
        );
        customerId = customer.id;
        await setPendingTenantStripeCustomerId(db, tenantId, customerId);
      }

      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer: customerId,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${requireEnv("ADMIN_APP_URL")}/login?checkout=success`,
        cancel_url: `${requireEnv("ADMIN_APP_URL")}/billing`,
        metadata: { tenantId },
        subscription_data: checkoutTrialData(billing),
      });
      return json(200, { url: session.url });
    }

    // Multi-tier commercial launch: lets an already-active tenant actually move between
    // plans, which the Stripe customer portal link alone can't be relied on for -- whether
    // the portal even offers a plan switch depends on Stripe Dashboard configuration this
    // codebase has no control over. Updates the live subscription's price directly instead;
    // Stripe's own customer.subscription.updated webhook (see stripe-webhook's handler)
    // is what actually persists the new plan onto tenants.plan once Stripe confirms it,
    // so this endpoint never writes tenants.plan itself -- it only requests the change.
    if (method === "POST" && path === "/admin/billing/change-plan") {
      const billing = await getTenantBillingStatus(db, tenantId);
      // billing.status is already guaranteed "active" here -- this route isn't in
      // billingExemptRoutes above, so the global gate itself already 402s any other
      // status before this code ever runs.
      if (!billing?.stripeSubscriptionId) return json(400, { error: "no_active_subscription" });

      const requestedPlan = (JSON.parse(event.body ?? "{}") as { plan?: string }).plan;
      if (!requestedPlan || !(requestedPlan in PLAN_LIMITS)) return json(400, { error: "unknown_plan", plan: requestedPlan });
      if (requestedPlan === billing.plan) return json(409, { error: "already_on_plan", plan: requestedPlan });

      const creds = await getAppCredentials<StripeAppCredentials>("stripe");
      const priceId = resolvePlanPriceIds(creds)[requestedPlan];
      if (!priceId) return json(409, { error: "plan_not_available", plan: requestedPlan });

      const stripe = createStripeClient(creds);
      const subscription = await stripe.subscriptions.retrieve(billing.stripeSubscriptionId);
      const itemId = subscription.items.data[0]?.id;
      if (!itemId) return json(409, { error: "subscription_has_no_items" });

      await stripe.subscriptions.update(billing.stripeSubscriptionId, {
        items: [{ id: itemId, price: priceId }],
        proration_behavior: "create_prorations",
      });

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "plan_change_requested",
        entityType: "tenant",
        entityId: tenantId,
        before: { plan: billing.plan },
        after: { plan: requestedPlan },
      });

      return json(202, { requestedPlan });
    }

    if (method === "POST" && path === "/admin/billing/portal-session") {
      const billing = await getTenantBillingStatus(db, tenantId);
      if (!billing?.stripeCustomerId) return json(400, { error: "no_stripe_customer" });
      const creds = await getAppCredentials<StripeAppCredentials>("stripe");
      const stripe = createStripeClient(creds);
      const session = await stripe.billingPortal.sessions.create({
        customer: billing.stripeCustomerId,
        return_url: `${requireEnv("ADMIN_APP_URL")}/billing`,
      });
      return json(200, { url: session.url });
    }

    if (method === "GET" && path === "/admin/billing/details") {
      const billing = await getTenantBillingStatus(db, tenantId);
      if (!billing?.stripeCustomerId) return json(400, { error: "no_stripe_customer" });
      const creds = await getAppCredentials<StripeAppCredentials>("stripe");
      const stripe = createStripeClient(creds);

      const customer = await stripe.customers.retrieve(billing.stripeCustomerId, {
        expand: ["invoice_settings.default_payment_method"],
      });
      const paymentMethod =
        !customer.deleted &&
        customer.invoice_settings?.default_payment_method &&
        typeof customer.invoice_settings.default_payment_method === "object" &&
        customer.invoice_settings.default_payment_method.card
          ? {
              brand: customer.invoice_settings.default_payment_method.card.brand,
              last4: customer.invoice_settings.default_payment_method.card.last4,
              expMonth: customer.invoice_settings.default_payment_method.card.exp_month,
              expYear: customer.invoice_settings.default_payment_method.card.exp_year,
            }
          : null;

      const invoicesRes = await stripe.invoices.list({ customer: billing.stripeCustomerId, limit: 12 });
      const invoices = invoicesRes.data.map((inv) => ({
        id: inv.id,
        // Stripe's own human-facing invoice number (e.g. "INV-202404"), distinct from the
        // internal `id` above.
        number: inv.number ?? null,
        // Stripe amounts are minor units, but currencies such as JPY are zero-decimal.
        // Return the currency explicitly so the UI never assumes "cents == USD".
        amountMinorUnits: inv.amount_paid,
        currency: inv.currency,
        // Backward-compatible alias for older admin clients. New UI ignores this field.
        amountUsdCents: inv.amount_paid,
        createdAt: new Date(inv.created * 1000).toISOString(),
        status: inv.status,
        hostedInvoiceUrl: inv.hosted_invoice_url ?? null,
      }));
      // Real, from the same customer object already fetched above for the payment method --
      // not a separately-stored "billing email" anywhere in this platform's own schema.
      const billingEmail = !customer.deleted ? (customer.email ?? null) : null;

      let subscription:
        | {
            currentPeriodEnd: string | null;
            cancelAtPeriodEnd: boolean;
            priceAmount: number | null;
            priceCurrency: string | null;
            priceInterval: string | null;
            trialEnd: string | null;
          }
        | null = null;
      if (billing.stripeSubscriptionId) {
        const sub = await stripe.subscriptions.retrieve(billing.stripeSubscriptionId);
        // Stripe moved the billing-period fields off the subscription itself and onto
        // each subscription item in newer API versions -- this platform's subscriptions
        // are always single-item (one flat plan, see plan-limits.ts), so the first item
        // is the only one that could ever exist.
        const item = sub.items.data[0];
        subscription = {
          currentPeriodEnd: item?.current_period_end ? new Date(item.current_period_end * 1000).toISOString() : null,
          cancelAtPeriodEnd: sub.cancel_at_period_end,
          // The tenant's real, currently-active subscription price -- straight from Stripe,
          // not a figure this codebase invents or advertises anywhere else.
          priceAmount: item?.price.unit_amount ?? null,
          priceCurrency: item?.price.currency ?? null,
          priceInterval: item?.price.recurring?.interval ?? null,
          // Set only while the free trial (signup's own subscription_data.trial_period_days)
          // is still running; null once it ends, whether the card was successfully charged
          // or the subscription lapsed -- the billing page uses this to show the operator
          // exactly when they'll first actually be charged.
          trialEnd: sub.status === "trialing" && sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
        };
      }

      return json(200, { paymentMethod, invoices, subscription, billingEmail });
    }

    if (method === "POST" && path === "/admin/billing/cancel") {
      const billing = await getTenantBillingStatus(db, tenantId);
      if (!billing?.stripeSubscriptionId) return json(400, { error: "no_stripe_subscription" });
      const creds = await getAppCredentials<StripeAppCredentials>("stripe");
      const stripe = createStripeClient(creds);
      // cancel_at_period_end, not an immediate cancellation -- the tenant keeps access
      // (and its sync/AI-generation quota) through the period it already paid for, exactly
      // matching the plan card's own "次回更新日に契約終了となります" copy.
      const sub = await stripe.subscriptions.update(billing.stripeSubscriptionId, { cancel_at_period_end: true });
      const periodEnd = sub.items.data[0]?.current_period_end;
      const currentPeriodEnd = periodEnd ? new Date(periodEnd * 1000).toISOString() : null;
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "subscription_cancel_scheduled",
        entityType: "tenant",
        entityId: tenantId,
        after: { cancelAtPeriodEnd: true, currentPeriodEnd },
      });
      return json(200, { cancelAtPeriodEnd: sub.cancel_at_period_end, currentPeriodEnd });
    }

    if (method === "GET" && path === "/admin/tenant") {
      const [row] = await db
        .select({
          id: tenants.id,
          name: tenants.name,
          address: tenants.address,
          timezone: tenants.timezone,
          language: tenants.language,
          contactEmail: tenants.contactEmail,
        })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!row) return json(404, { error: "not_found" });
      return json(200, row);
    }

    // 請求・設定ページのテナント情報カードの編集アクション。contactEmail は売り越し・支払いの
    // お知らせの宛先、name は購入者への発送のお知らせに入る。address/timezone/language は表示だけ。
    if (method === "PATCH" && path === "/admin/tenant") {
      const body = JSON.parse(event.body ?? "{}") as {
        name?: string;
        address?: string | null;
        timezone?: string | null;
        language?: string | null;
        contactEmail?: string | null;
      };
      const patch: Partial<typeof tenants.$inferInsert> = {};
      if (Object.values(body).some((v) => v !== null && (typeof v !== "string" || v.length > 500))) {
        return json(400, { error: "invalid_text", message: "入れた内容が長すぎるか、文字ではありません。" });
      }
      if ("name" in body) {
        // It goes into the subject of mails: one line.
        const name = body.name?.replace(/\s+/g, " ").trim() ?? "";
        if (!name || name.length > 120) return json(400, { error: "invalid_name", message: "事業者名は、1文字以上120文字までで入れてください。" });
        patch.name = name;
      }
      if ("address" in body) patch.address = body.address?.trim() || null;
      if ("timezone" in body) patch.timezone = body.timezone?.trim() || null;
      if ("language" in body) patch.language = body.language?.trim() || null;
      if ("contactEmail" in body) {
        const typed = body.contactEmail?.trim();
        const contactEmail = typed ? readEmailAddress(typed) : null;
        if (typed && !contactEmail) return json(400, { error: "invalid_contact_email", message: "連絡先メールアドレスの形が正しくありません。「@」や「.」の抜けがないか確かめて、1つだけ入れてください。" });
        patch.contactEmail = contactEmail;
      }
      if (Object.keys(patch).length === 0) return json(400, NOTHING_TO_CHANGE);

      const [updated] = await db.update(tenants).set(patch).where(eq(tenants.id, tenantId)).returning({
        id: tenants.id,
        name: tenants.name,
        address: tenants.address,
        timezone: tenants.timezone,
        language: tenants.language,
        contactEmail: tenants.contactEmail,
      });
      if (!updated) return json(404, { error: "not_found" });
      await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "tenant_settings_updated", entityType: "tenant", entityId: tenantId, after: patch });
      return json(200, updated);
    }

    // 通知設定タブ。実際に送るのは billingNotice(stripe-webhook)と inventoryDiffAlert
    // (double-sale-alert)だけで、画面もこの2つだけを出す。メールを送れる状態かどうかも返す。
    if (method === "GET" && path === "/admin/tenant/notification-preferences") {
      const [row] = await db.select({ notificationPreferences: tenants.notificationPreferences, contactEmail: tenants.contactEmail }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!row) return json(404, { error: "not_found" });
      return json(200, { ...resolveNotificationPreferences(row.notificationPreferences), emailReady: isEmailReady(), emailTo: row.contactEmail ?? null });
    }

    if (method === "PATCH" && path === "/admin/tenant/notification-preferences") {
      const body = JSON.parse(event.body ?? "{}") as Record<string, unknown>;
      const allowedKeys = Object.keys(DEFAULT_NOTIFICATION_PREFERENCES);
      const patch: Record<string, boolean> = {};
      for (const key of allowedKeys) {
        if (typeof body[key] === "boolean") patch[key] = body[key] as boolean;
      }
      const [existing] = await db.select({ notificationPreferences: tenants.notificationPreferences }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!existing) return json(404, { error: "not_found" });
      const merged = { ...resolveNotificationPreferences(existing.notificationPreferences), ...patch };
      await db.update(tenants).set({ notificationPreferences: merged }).where(eq(tenants.id, tenantId));
      return json(200, merged);
    }

    // 自動出品(V14 §3)。事前承認の条件を保存する。オンにするには eBay 出品手数料への同意が
    // 必須(AutoPublishPolicy の検証)。変更は前後の値を監査ログに残す。
    if (method === "GET" && path === "/admin/tenant/auto-publish") {
      const [policy, publishedToday, held] = await Promise.all([
        getAutoPublishPolicy(db, tenantId),
        getAutoPublishedToday(db, tenantId),
        db
          .select({ productId: auditLog.entityId, after: auditLog.after, createdAt: auditLog.createdAt })
          .from(auditLog)
          .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "ebay_auto_publish_held")))
          .orderBy(desc(auditLog.createdAt))
          .limit(20),
      ]);
      return json(200, { policy, publishedToday, recentHolds: held });
    }

    if (method === "PATCH" && path === "/admin/tenant/auto-publish") {
      const body = JSON.parse(event.body ?? "{}") as Record<string, unknown>;
      const before = await getAutoPublishPolicy(db, tenantId);
      const parsed = AutoPublishPolicy.safeParse({ ...before, ...body });
      if (!parsed.success) return json(400, { error: "invalid_auto_publish_policy", issues: parsed.error.issues.map((i) => i.message) });
      await setAutoPublishPolicy(db, tenantId, parsed.data);
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "auto_publish_policy_updated",
        entityType: "tenant",
        entityId: tenantId,
        before,
        after: parsed.data,
      });
      return json(200, { policy: parsed.data });
    }

    // 価格設定タブ: テナント全体のデフォルト値。null = このプラットフォーム自体のハード
    // コード済みフォールバック(@ai-ec/core の DEFAULT_SHIPPING_USD / DEFAULT_TARGET_MARGIN_
    // RATIO)を使う、という意味 -- 商品ごとの上書き(product_master)は引き続き最優先される。
    if (method === "GET" && path === "/admin/tenant/pricing-defaults") {
      const [row] = await db
        .select({
          defaultShippingCostJpyDomestic: tenants.defaultShippingCostJpyDomestic,
          defaultShippingCostJpyIntl: tenants.defaultShippingCostJpyIntl,
          defaultTargetMarginBasisPoints: tenants.defaultTargetMarginBasisPoints,
        })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!row) return json(404, { error: "not_found" });
      return json(200, row);
    }

    if (method === "PATCH" && path === "/admin/tenant/pricing-defaults") {
      const body = JSON.parse(event.body ?? "{}") as {
        defaultShippingCostJpyDomestic?: number | null;
        defaultShippingCostJpyIntl?: number | null;
        defaultTargetMarginPercent?: number | null;
      };
      const patch: Partial<typeof tenants.$inferInsert> = {};
      if ("defaultShippingCostJpyDomestic" in body) {
        patch.defaultShippingCostJpyDomestic = amountOrNull(body.defaultShippingCostJpyDomestic);
      }
      if ("defaultShippingCostJpyIntl" in body) {
        patch.defaultShippingCostJpyIntl = amountOrNull(body.defaultShippingCostJpyIntl);
      }
      if ("defaultTargetMarginPercent" in body) {
        patch.defaultTargetMarginBasisPoints = amountOrNull(body.defaultTargetMarginPercent, 100);
      }
      if (Object.values(patch).some((v) => v === undefined)) return json(400, INVALID_AMOUNT);
      if (Object.keys(patch).length === 0) return json(400, NOTHING_TO_CHANGE);
      const [updated] = await db.update(tenants).set(patch).where(eq(tenants.id, tenantId)).returning({
        defaultShippingCostJpyDomestic: tenants.defaultShippingCostJpyDomestic,
        defaultShippingCostJpyIntl: tenants.defaultShippingCostJpyIntl,
        defaultTargetMarginBasisPoints: tenants.defaultTargetMarginBasisPoints,
      });
      if (!updated) return json(404, { error: "not_found" });
      await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "pricing_defaults_updated", entityType: "tenant", entityId: tenantId, after: patch });
      return json(200, updated);
    }

    // V17 無料20商品の選択: BASE products not imported (limit reached or not picked), the
    // plan's slots, and selection mode. DB only.
    if (method === "GET" && path === "/admin/product-candidates") {
      const billing = await getTenantBillingStatus(db, tenantId);
      const limit = getPlanLimits(billing?.plan ?? "standard").maxProducts;
      const [list, slots, [tenant]] = await Promise.all([
        listProductCandidates(db, tenantId, event.queryStringParameters?.q),
        productSlots(db, tenantId, limit),
        db.select({ mode: tenants.productSelectionMode }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
      ]);
      return json(200, { ...list, slots, selectionMode: tenant?.mode ?? false });
    }

    if (method === "POST" && /^\/admin\/product-candidates\/[^/]+\/pin$/.test(path)) {
      const sku = decodeURIComponent(path.split("/")[3]!);
      const body = JSON.parse(event.body ?? "{}") as { pinned?: unknown };
      if (typeof body.pinned !== "boolean") return json(400, { error: "invalid_pinned" });
      if (!(await setCandidatePinned(db, tenantId, sku, body.pinned))) return json(404, { error: "not_found" });
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: body.pinned ? "product_candidate_pinned" : "product_candidate_unpinned",
        entityType: "product_candidate",
        entityId: sku,
      });
      return json(200, { sku, pinned: body.pinned });
    }

    if (method === "PATCH" && path === "/admin/tenant/product-selection") {
      const body = JSON.parse(event.body ?? "{}") as { enabled?: unknown };
      if (typeof body.enabled !== "boolean") return json(400, { error: "invalid_enabled" });
      await setProductSelectionMode(db, tenantId, body.enabled);
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "product_selection_mode_changed",
        entityType: "tenant",
        entityId: tenantId,
        after: { enabled: body.enabled },
      });
      return json(200, { selectionMode: body.enabled });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/unimport$/.test(path)) {
      const id = path.split("/")[3]!;
      const result = await unimportProduct(db, tenantId, id);
      if (!result.ok) return json(result.error === "not_found" ? 404 : 409, result);
      await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "product_unimported", entityType: "product", entityId: id, after: { sku: result.sku } });
      return json(200, result);
    }

    // V18 今日やること: open orders to ship, tracking not yet on eBay, listings waiting for
    // input, profit holds and pauses, unresolved errors -- one DB-only read for the dashboard.
    if (method === "GET" && path === "/admin/today") {
      const [s, [baseAccountId], [ebayAccountId], [tenantRow], autoPublish, productCount, reviewPending, templatesSaved] = await Promise.all([
        getTodaySummary(db, tenantId),
        listConnectedAccountIds(db, tenantId, "base"),
        listConnectedAccountIds(db, tenantId, "ebay"),
        db
          .select({ policy: tenants.ebayFulfillmentPolicyId, location: tenants.ebayLocationKey })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1),
        getAutoPublishPolicy(db, tenantId),
        countManagedProducts(db, tenantId),
        // For the menu's 確認待ち badge and the home's list. Holds are counted apart (listingHolds,
        // priceHolds), and what is already approved is not waiting for the seller.
        countWaitingForApproval(db, tenantId),
        hasListingTemplate(db, tenantId),
      ]);
      return json(200, {
        ...s,
        reviewPending,
        // V19 はじめに: what is still missing for "BASEに登録するだけで海外販売".
        setup: {
          baseConnected: Boolean(baseAccountId),
          ebayConnected: Boolean(ebayAccountId),
          ebayPoliciesConfigured: Boolean(tenantRow?.policy),
          ebayLocationConfigured: Boolean(tenantRow?.location),
          profitPolicySet: s.profitPolicySet,
          productsImported: productCount > 0,
          autoPublishEnabled: autoPublish.enabled,
          // V2 はじめに (12章): the shop's own description templates, optional.
          templatesSaved,
        },
        unshipped: {
          ...s.unshipped,
          oldestPlacedAt: s.unshipped.oldestPlacedAt?.toISOString() ?? null,
          oldest: s.unshipped.oldest.map((o) => ({ ...o, placedAt: o.placedAt.toISOString() })),
        },
      });
    }

    // 自動出品の準備状況: each thing still missing for "BASEに登録するだけで eBay に出品", in
    // order, with where it is fixed. Reading it also refreshes the shared FX quote when it is
    // older than 6 hours (at most one external fetch per 6 hours for every tenant together).
    if (method === "GET" && path === "/admin/auto-publish/readiness") {
      const [[baseAccountId], [ebayAccountId], [tenantRow], autoPublish, profitPolicy, fx, publishedToday] = await Promise.all([
        listConnectedAccountIds(db, tenantId, "base"),
        listConnectedAccountIds(db, tenantId, "ebay"),
        db
          .select({ policy: tenants.ebayFulfillmentPolicyId, location: tenants.ebayLocationKey, intl: tenants.defaultShippingCostJpyIntl })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1),
        getAutoPublishPolicy(db, tenantId),
        getProfitPolicy(db, tenantId),
        getFxQuote(db),
        getAutoPublishedToday(db, tenantId),
      ]);
      const readiness = autoPublishReadiness({
        baseConnected: Boolean(baseAccountId),
        ebayConnected: Boolean(ebayAccountId),
        ebayPoliciesConfigured: Boolean(tenantRow?.policy),
        ebayLocationConfigured: Boolean(tenantRow?.location),
        intlShippingSet: tenantRow?.intl != null,
        profitPolicySet: profitPolicy !== null,
        fx: fx ? { fresh: isFxQuoteFresh(fx) } : null,
        autoPublishEnabled: autoPublish.enabled,
        feesAcknowledged: autoPublish.acknowledgedListingFees,
      });
      return json(200, {
        ...readiness,
        fx: fx ? { usdPerJpy: fx.usdPerJpy, rateDate: fx.rateDate, fresh: isFxQuoteFresh(fx) } : null,
        // maxPerDay: the plan's limit (kept under this name for the screens that read it).
        autoPublish: { maxPerDay: autoPublishLimit((await getTenantBillingStatus(db, tenantId))?.plan ?? "standard"), publishedToday },
      });
    }

    // V15 利益保護: the merchant's own fee schedule, minimum profit and repricing rules.
    // Nothing here has a default: fees and FX are never guessed (no policy = the legacy
    // price path, and automatic publishing stays off).
    if (method === "GET" && path === "/admin/tenant/profit-policy") {
      const [policy, fx, repricesToday] = await Promise.all([getProfitPolicy(db, tenantId), getFxQuote(db), getRepricesToday(db, tenantId)]);
      return json(200, {
        policy,
        fx: fx ? { usdPerJpy: fx.usdPerJpy, rateDate: fx.rateDate, fetchedAt: fx.fetchedAt.toISOString(), fresh: isFxQuoteFresh(fx) } : null,
        repricesToday,
      });
    }

    // PATCH with the whole policy (the admin proxy has no PUT); it replaces the stored one.
    if (method === "PATCH" && path === "/admin/tenant/profit-policy") {
      const body = JSON.parse(event.body ?? "{}") as Record<string, unknown> | null;
      const before = await getProfitPolicy(db, tenantId);
      if (body === null || (typeof body === "object" && body.clear === true)) {
        await setProfitPolicy(db, tenantId, null);
        await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "profit_policy_cleared", entityType: "tenant", entityId: tenantId, before });
        return json(200, { policy: null });
      }
      // confirmedAt is the server's record of when the merchant confirmed these values.
      const parsed = ProfitPolicy.safeParse({ ...body, ebayBuyerShipping: before?.ebayBuyerShipping, confirmedAt: new Date().toISOString() });
      if (!parsed.success) {
        return json(400, { error: "invalid_profit_policy", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
      }
      await setProfitPolicy(db, tenantId, parsed.data);
      if (!parsed.data.ebayBuyerShipping) await readBuyerShipping(db, tenantId);
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "profit_policy_updated",
        entityType: "tenant",
        entityId: tenantId,
        before,
        after: parsed.data,
      });
      return json(200, { policy: parsed.data });
    }

    // V3 A1: eBay の相場チェック (active listings like this one; read only).
    if (method === "GET" && /^\/admin\/products\/[^/]+\/market-prices$/.test(path)) {
      const id = path.split("/")[3]!;
      try {
        const creds = await getAppCredentials<EbayAppCredentials>("ebay");
        const adapter = createEbayAdapter(creds);
        const port: MarketSearchPort = {
          search: async (params) => adapter.searchActiveListings(await adapter.getApplicationAccessToken(), params),
        };
        return json(200, await marketPrices(db, tenantId, id, port));
      } catch (e) {
        if (e instanceof MarketPriceError) {
          const status = { not_found: 404, busy: 429, ebay_failed: 502, no_english_title: 409 }[e.code];
          return json(status, { error: e.code, message: e.message });
        }
        throw e;
      }
    }

    // V3 A2: a discounted offer to the buyers watching this listing. Sent only on the
    // seller's press. See watcher-offer.ts.
    if ((method === "GET" || method === "POST") && /^\/admin\/products\/[^/]+\/watcher-offer$/.test(path)) {
      const id = path.split("/")[3]!;
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected", message: "先に eBay をつないでください。" });
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      let token: Promise<string> | undefined;
      const accessToken = () => (token ??= getValidAccessToken(db, tenantId, adapter, accountId));
      const port: WatcherOfferPort = {
        fx: () => getFxQuote(db),
        snapshot: async (sku) => adapter.getListingSnapshot(await accessToken(), sku),
        hasInterestedBuyers: async (listingId) => adapter.hasInterestedBuyers(await accessToken(), listingId),
        send: async (offer) => adapter.sendOfferToInterestedBuyers(await accessToken(), offer),
      };
      try {
        if (method === "GET") return json(200, await watcherOfferState(db, tenantId, id, port));
        return json(200, await sendWatcherOffer(db, tenantId, actorFromEvent(event), id, event.body ? JSON.parse(event.body) : null, port));
      } catch (e) {
        if (e instanceof WatcherOfferError) return json(WATCHER_OFFER_STATUS[e.code], { error: e.code, message: e.message });
        if (e instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw e;
      }
    }

    // The number eBay shows against the one it should, and lowering it. See ebay-stock.ts.
    if ((method === "GET" || method === "POST") && /^\/admin\/products\/[^/]+\/ebay-stock$/.test(path)) {
      const id = path.split("/")[3]!;
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected", message: "先に eBay をつないでください。" });
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const port: EbayStockPort = {
        read: (sku) => adapter.getInventory(accessToken, sku),
        write: (sku, quantity) => adapter.setInventory(accessToken, sku, quantity),
      };
      try {
        if (method === "GET") return json(200, await ebayStockState(db, tenantId, id, port));
        return json(200, await matchEbayStock(db, tenantId, actorFromEvent(event), id, event.body ? JSON.parse(event.body) : null, port));
      } catch (e) {
        if (e instanceof EbayStockError) return json(EBAY_STOCK_STATUS[e.code], { error: e.code, message: e.message });
        if (e instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw e;
      }
    }

    // V15: floor/target price and profit for one product with today's inputs -- the same
    // numbers ebay-sync-worker and price-guard use, shown before anything is sent.
    if (method === "GET" && /^\/admin\/products\/[^/]+\/profit-preview$/.test(path)) {
      const id = path.split("/")[3]!;
      const [product] = await db
        .select({ priceJpy: productMaster.priceJpy, costJpy: productMaster.costJpy, shippingCostUsdCents: productMaster.shippingCostUsdCents })
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "not_found" });
      const [listing] = await db
        .select({
          lastSyncedPriceUsdCents: channelListings.lastSyncedPriceUsdCents,
          lastSyncedPriceJpy: channelListings.lastSyncedPriceJpy,
          externalId: channelListings.externalId,
          pausedReason: channelListings.pausedReason,
        })
        .from(channelListings)
        .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, id), eq(channelListings.channel, "ebay")))
        .limit(1);
      const [policy, fx, guardProduct] = await Promise.all([getProfitPolicy(db, tenantId), getFxQuote(db), loadGuardProduct(db, tenantId, product)]);
      const r = computePriceBands(policy, guardProduct, fx, new Date());
      // V2 9章: what a sale on BASE leaves, from the merchant's own numbers (shown either way).
      const base = baseSaleProfit(policy, guardProduct);
      const baseSale = base.ok ? base : { ok: false as const, reasons: base.reasons, messages: base.reasons.map((x) => BASE_SALE_REASON_LABELS[x]) };
      // A BASE price that moved so far that the worker keeps eBay's until the seller decides.
      const waits = listing?.externalId ? await priceSwingToAsk(db, tenantId, { id, priceJpy: product.priceJpy }, listing.lastSyncedPriceJpy) : null;
      const priceWaiting = waits ? { fromJpy: listing!.lastSyncedPriceJpy, toJpy: product.priceJpy } : null;
      if (!r.ok) return json(200, { ok: false, reasons: r.reasons, messages: r.reasons.map((x) => PRICE_HOLD_LABELS[x]), baseSale, priceWaiting });
      const current = listing?.lastSyncedPriceUsdCents ?? null;
      return json(200, {
        ok: true,
        // Whether 利益 is after the purchase cost, or what is left beyond a BASE sale.
        costBasis: policy?.costBasis ?? null,
        floorUsdCents: r.bands.floorUsdCents,
        targetUsdCents: r.bands.targetUsdCents,
        basisJpy: r.bands.basisJpy,
        atFloor: profitAtPrice(r.bands, r.bands.floorUsdCents),
        atTarget: profitAtPrice(r.bands, r.bands.targetUsdCents),
        // A second price for the screen's estimate of any other: floor and target may be one.
        atDouble: profitAtPrice(r.bands, r.bands.targetUsdCents * 2),
        current: current === null ? null : profitAtPrice(r.bands, current),
        pausedReason: listing?.pausedReason ?? null,
        // A price of the seller's own is moved later as well while this is on.
        autoRepricing: policy?.repricing?.enabled ?? false,
        fxRateDate: fx?.rateDate ?? null,
        // For the screen's breakdown: the day's rate, the rate the money arrives at, the shipping.
        rates: {
          usDutyBps: policy?.usDutyBps ?? null,
          jpyPerUsd: 1 / fx!.usdPerJpy,
          payoutJpyPerUsd: r.bands.payoutJpyPerUsdMicros / 1_000_000,
          shippingJpy: Math.round((r.bands.intlShippingUsdCents * r.bands.payoutJpyPerUsdMicros) / 100_000_000),
          buyerShippingUsdCents: r.bands.model.ebayBuyerShippingUsdCents,
        },
        baseSale,
        priceWaiting,
      });
    }

    // Phase 3 of the SaaS conversion ("plan quota enforcement"). Informational only --
    // unlike the two billing routes above, this stays inside the normal billing-active
    // gate (an inactive tenant has nothing productive to do with its usage numbers).
    if (method === "GET" && path === "/admin/usage") {
      const billing = await getTenantBillingStatus(db, tenantId);
      const limits = getPlanLimits(billing?.plan ?? "standard");
      const [productsUsed, ai, ebaySyncsUsed, photosUsed, autoPublishedToday, ebayListed] = await Promise.all([
        countManagedProducts(db, tenantId),
        getAiUsage(db, tenantId),
        getMonthlyEbaySyncCount(db, tenantId),
        getMonthlyPhotoUploadCount(db, tenantId),
        getAutoPublishedToday(db, tenantId),
        countChannelListingsByStatus(db, tenantId, "ebay", "published"),
      ]);
      const aiGenerationsUsed = ai.monthCount;
      const now = new Date();
      const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      return json(200, {
        products: { used: productsUsed, limit: limits.maxProducts },
        aiGenerations: { used: aiGenerationsUsed, limit: limits.maxAiGenerationsPerMonth, periodStart: periodStart.toISOString() },
        aiGenerationsToday: { used: ai.dayCount, limit: limits.maxAiGenerationsPerDay, periodStart: startOfJstDay(now).toISOString() },
        // Yen, rounded up from the milli-yen counter. Budget 0 = free AI tiers only.
        aiCost: { usedJpy: Math.ceil(ai.monthCostMilliJpy / 1000), budgetJpy: limits.aiCostBudgetMilliJpyPerMonth / 1000, periodStart: periodStart.toISOString() },
        // 在庫監視ページの「監視対象商品数」と同じ real signal -- この基盤には商品カタログ
        // 全体とは別の「監視SKU」概念がないため、同じ数値・上限を再利用する。
        monitoredSkus: { used: productsUsed, limit: limits.maxProducts },
        ebaySyncs: { used: ebaySyncsUsed, limit: limits.maxEbaySyncsPerMonth, periodStart: periodStart.toISOString() },
        photoUploads: { used: photosUsed, limit: limits.maxPhotoUploadsPerMonth, periodStart: startOfJstMonth(now).toISOString() },
        // Auto-publish stops at the plan's limit (autoPublishLimit), counted per JST day.
        autoPublishToday: { used: autoPublishedToday, limit: autoPublishLimit(billing?.plan ?? "standard"), periodStart: startOfJstDay(now).toISOString() },
        // eBay's own free listings (not a limit of this service): listed now against the 250 a
        // month eBay lists without an insertion fee. Shown only when the plan can go past it.
        ebayListings: {
          active: ebayListed,
          freePerMonth: EBAY_FREE_LISTINGS_PER_MONTH,
          insertionFeeUsdCents: EBAY_INSERTION_FEE_USD_CENTS,
          planCanExceed: limits.maxProducts > EBAY_FREE_LISTINGS_PER_MONTH,
        },
      });
    }

    if (method === "GET" && path === "/admin/products") {
      const products = await db
        .select()
        .from(productMaster)
        .where(eq(productMaster.tenantId, tenantId))
        .orderBy(desc(productMaster.updatedAt))
        .limit(200);
      return json(200, { products });
    }

    // --- 商品マスター table redesign: real server-side pagination/filtering, and catalog-
    // wide KPI counts (independent of whatever filter is active, matching the design's KPI
    // row staying constant while the table below it is filtered). Placed BEFORE the
    // single-product GET below, since that route's /^\/admin\/products\/[^/]+$/ regex would
    // otherwise treat "list" as a product id.
    //
    // No "category" filter/column: product_master has no category field (grepped the whole
    // schema) -- this platform doesn't track a product taxonomy today, so a category filter
    // here would have nothing real to query against. The frontend renders that filter as a
    // visible-but-inert "すべて" only, not a fabricated API.
    if (method === "GET" && path === "/admin/products/list") {
      const limit = Math.min(100, Math.max(1, Number(event.queryStringParameters?.limit) || 10));
      const offset = Math.max(0, Number(event.queryStringParameters?.offset) || 0);
      const statusParsed = ProductStatus.safeParse(event.queryStringParameters?.status);
      const channelParsed = ChannelType.safeParse(event.queryStringParameters?.channel);
      const syncStatusRaw = event.queryStringParameters?.syncStatus;
      const syncStatus = (["none", "pending", "pending_approval", "published", "update_pending", "error", "delisted"] as const).find(
        (s) => s === syncStatusRaw,
      );
      const q = event.queryStringParameters?.q?.trim();
      // 在庫監視 page's filter dimension -- distinct from `status` (product lifecycle) above.
      // possible_double_sale/inventory_drift are never a persisted column (see the sets built
      // below), so this can't be a plain `eq()` -- it narrows to a precomputed id list instead.
      const diffStatusRaw = event.queryStringParameters?.diffStatus;
      const diffStatus = (["attention", "possible_double_sale", "sold_out"] as const).find((s) => s === diffStatusRaw);

      // The 商品 page (view=catalog) only needs the table and its five KPI cards: one SQL
      // statement (packages/db/src/product-catalog.ts). The general path below also builds the
      // 在庫監視 aggregates with ~30 query-builder queries, which never finished in production
      // on the Workers free plan's 10ms CPU budget (STATE.md decision 54).
      if (event.queryStringParameters?.view === "catalog") {
        const page = await listCatalogProducts(db, tenantId, {
          limit,
          offset,
          q: q || undefined,
          status: statusParsed.success ? statusParsed.data : undefined,
          sourceChannel: channelParsed.success ? channelParsed.data : undefined,
          ebaySyncStatus: syncStatus,
        });
        return json(200, page);
      }

      // Whole-tenant, independent of the current page/filter -- feeds both the diffStatus
      // filter above and the inventoryKpi/inventoryHealthByChannel aggregates below, same
      // "KPI never scoped to the currently-filtered page" convention as every other list KPI
      // in this file. Cheap: these are rare, unresolved-only rows, never the full catalog.
      const [unresolvedDrift, unresolvedDoubleSale, safetyStockBySourceChannel] = await Promise.all([
        db
          .select({ productId: syncErrors.productId, channel: syncErrors.channel, payload: syncErrors.payload })
          .from(syncErrors)
          .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, "inventory_drift"), eq(syncErrors.resolved, false))),
        db
          .select({ productId: syncErrors.productId, channel: syncErrors.channel })
          .from(syncErrors)
          .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, "possible_double_sale"), eq(syncErrors.resolved, false))),
        db
          .select({ sourceChannel: productMaster.sourceChannel, count: sql<number>`count(*)::int` })
          .from(productMaster)
          .leftJoin(inventoryMaster, eq(inventoryMaster.productId, productMaster.id))
          .where(and(eq(productMaster.tenantId, tenantId), sql`${productMaster.sourceChannel} <> 'ebay' AND ${inventoryMaster.safetyStockBuffer} > 0 AND ${inventoryMaster.quantity} > 1`))
          .groupBy(productMaster.sourceChannel),
      ]);

      const driftByProduct = new Map<string, { channel: string | null; diff: number | null }>();
      const driftProductIdsByChannel: Record<string, Set<string>> = { base: new Set(), ebay: new Set() };
      for (const row of unresolvedDrift) {
        if (!row.productId) continue;
        const payload = row.payload as { liveQuantity?: number; expectedQuantity?: number } | null;
        const diff =
          payload && typeof payload.liveQuantity === "number" && typeof payload.expectedQuantity === "number"
            ? payload.liveQuantity - payload.expectedQuantity
            : null;
        if (!driftByProduct.has(row.productId)) driftByProduct.set(row.productId, { channel: row.channel, diff });
        if (row.channel === "base" || row.channel === "ebay") driftProductIdsByChannel[row.channel]!.add(row.productId);
      }
      const doubleSaleProductIds = new Set(unresolvedDoubleSale.map((r) => r.productId).filter((id): id is string => Boolean(id)));
      const doubleSaleProductIdsByChannel: Record<string, Set<string>> = { base: new Set(), ebay: new Set() };
      for (const row of unresolvedDoubleSale) {
        if (row.productId && (row.channel === "base" || row.channel === "ebay")) doubleSaleProductIdsByChannel[row.channel]!.add(row.productId);
      }
      const safetyStockCountByChannel: Record<string, number> = { base: 0, ebay: 0 };
      let safetyStockCountCentral = 0;
      for (const row of safetyStockBySourceChannel) {
        safetyStockCountCentral += row.count;
        // Held back on eBay alone, never on BASE (calculateChannelAvailableQuantity).
        if (row.sourceChannel === "base") safetyStockCountByChannel.ebay! += row.count;
      }

      // Rows, total and KPIs from the same one-statement query as the 商品 page (the old ~4
      // queries per row did not fit the Workers free plan's CPU budget; STATE.md decision 55).
      let productIds: string[] | undefined;
      if (diffStatus === "possible_double_sale") productIds = [...doubleSaleProductIds];
      else if (diffStatus === "attention") productIds = [...driftByProduct.keys()].filter((id) => !doubleSaleProductIds.has(id));
      const [catalog, baseConfidence, ebayConfidence] = await Promise.all([
        listCatalogProducts(db, tenantId, {
          limit,
          offset,
          q: q || undefined,
          status: statusParsed.success ? statusParsed.data : undefined,
          sourceChannel: channelParsed.success ? channelParsed.data : undefined,
          ebaySyncStatus: syncStatus,
          productIds,
          soldOutOnly: diffStatus === "sold_out",
        }),
        computeSyncConfidence(db, tenantId, "base"),
        computeSyncConfidence(db, tenantId, "ebay"),
      ]);
      const catalogTotal = catalog.kpi.total;
      const soldOut = catalog.kpi.soldOut;

      function diffStatusForProduct(productId: string): { code: string; diff: number | null } {
        if (doubleSaleProductIds.has(productId)) return { code: "possible_double_sale", diff: null };
        const drift = driftByProduct.get(productId);
        if (drift) return { code: "attention", diff: drift.diff };
        return { code: "normal", diff: 0 };
      }

      const doubleSaleCentralCount = doubleSaleProductIds.size;
      const driftCentralCount = driftByProduct.size;
      const diffCentralCount = new Set([...driftByProduct.keys(), ...doubleSaleProductIds]).size;

      function healthBucket(channel: "base" | "ebay" | "central") {
        const doubleSale = channel === "central" ? doubleSaleCentralCount : doubleSaleProductIdsByChannel[channel]!.size;
        const drift =
          channel === "central"
            ? driftCentralCount
            : [...driftProductIdsByChannel[channel]!].filter((id) => !doubleSaleProductIdsByChannel[channel]!.has(id)).length;
        const safetyStock = channel === "central" ? safetyStockCountCentral : safetyStockCountByChannel[channel]!;
        // soldOut is reused as-is across all three rows (a product out of central stock is out
        // of stock everywhere) -- not independently tracked per channel anywhere in this schema.
        // normal is a non-negative remainder, not an independently-fetched set, so an unlikely
        // overlap (e.g. a product both drift-flagged AND sold out) is undercounted here rather
        // than double-subtracted -- documented approximation, not a fabricated number.
        const normal = Math.max(0, catalogTotal - doubleSale - drift - soldOut - safetyStock);
        return { normal, safetyStock, drift, possibleDoubleSale: doubleSale, soldOut, total: catalogTotal };
      }

      const trendSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const trendRows = await db
        .select({ errorCode: syncErrors.errorCode, createdAt: syncErrors.createdAt })
        .from(syncErrors)
        .where(
          and(
            eq(syncErrors.tenantId, tenantId),
            inArray(syncErrors.errorCode, ["inventory_drift", "possible_double_sale"]),
            gte(syncErrors.createdAt, trendSince),
          ),
        );
      const trendByDay = new Map<string, { diffCount: number; possibleDoubleSaleCount: number }>();
      for (const row of trendRows) {
        const day = jstDate(row.createdAt);
        const bucket = trendByDay.get(day) ?? { diffCount: 0, possibleDoubleSaleCount: 0 };
        if (row.errorCode === "possible_double_sale") bucket.possibleDoubleSaleCount += 1;
        else bucket.diffCount += 1;
        trendByDay.set(day, bucket);
      }
      const inventoryTrend = Array.from({ length: 7 }, (_, i) => {
        const date = jstDate(new Date(Date.now() - (6 - i) * DAY_MS));
        const bucket = trendByDay.get(date) ?? { diffCount: 0, possibleDoubleSaleCount: 0 };
        return { date, ...bucket };
      });

      return json(200, {
        products: catalog.products.map((row) => ({ ...row, diffStatus: diffStatusForProduct(row.id) })),
        total: catalog.total,
        kpi: catalog.kpi,
        // Additive, 在庫監視-page-specific aggregates -- independent of `kpi` above, which the
        // existing /products page already relies on and must keep meaning exactly what it did.
        inventoryKpi: {
          monitored: catalogTotal,
          diffCount: diffCentralCount,
          safetyStockAppliedCount: safetyStockCountCentral,
          possibleDoubleSaleCount: doubleSaleCentralCount,
          reconstructPendingCount: driftCentralCount,
          syncedRate: Math.round((baseConfidence.score + ebayConfidence.score) / 2),
        },
        inventoryHealthByChannel: { base: healthBucket("base"), ebay: healthBucket("ebay"), central: healthBucket("central") },
        inventoryTrend,
      });
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+$/.test(path)) {
      const id = path.split("/")[3]!;
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "not_found" });
      const listings = await db
        .select()
        .from(channelListings)
        .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, id)));
      const [inventory] = await db
        .select()
        .from(inventoryMaster)
        .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, id)))
        .limit(1);
      // The AI draft (English title/description/item specifics) was previously never
      // returned to the frontend at all -- the products page could only blindly approve
      // or reject, never actually show a human what the AI generated. Included here,
      // additively, rather than as a separate route, since every caller of this existing
      // endpoint already wants "everything about this one product."
      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      // Why there is no eBay draft yet, when the rules held it for the seller (the drafts
      // page has the full form; the product page says what to fix).
      const [hold] = await db
        .select({ gaps: listingHolds.gaps, missingAspects: listingHolds.missingAspects })
        .from(listingHolds)
        .where(and(eq(listingHolds.tenantId, tenantId), eq(listingHolds.productId, id)))
        .limit(1);
      const reserved = (await scheduledPublishes(db, tenantId, [id])).get(id);
      // "price_changed" is not a mismatch: the draft's text still fits and the sync workers
      // reprice it on the way out (draftFreshness). Only "stale" needs a regenerated draft.
      return json(200, {
        product,
        listings,
        inventory,
        // The text as it goes to eBay (ebay-sync-worker leaves the search words out too).
        // Item specifics likewise: the seller's own entries win over the draft's. The price is
        // the one the worker sends: moved with BASE's, when that changed since.
        draft: draft ? { ...draft, suggestedPriceUsd: product.priceJpy > 0 && draft.sourcePriceJpy !== 0 ? draftPriceCents(draft, product) : draft.suggestedPriceUsd, itemSpecifics: mergeMerchantAspects(draft.itemSpecifics, product.merchantAspects), descriptionHtmlEn: withoutKeywordLinesHtml(draft.descriptionHtmlEn), freshness: draftFreshness(draft, product) } : null,
        hold: hold
          ? {
              reasons: hold.gaps.map((g) => RULE_GAP_LABELS[g as RuleGap] ?? g),
              missingAspects: hold.missingAspects,
            }
          : null,
        // Approved for a time to come; "changed" = it will not go out then, but ask again.
        scheduledPublish: reserved
          ? { at: reserved.at.toISOString(), changed: reserved.approvedContent !== (await approvedContentKey(db, tenantId, id)) }
          : null,
        // The description seems to be about another product: the approval screens ask to look.
        otherProductNames: otherProductNames(product.title, product.descriptionJa),
      });
    }

    // V2 一元管理: edit a product here and have it reach BASE and eBay, with each edit's
    // history and where it reached. See product-edit.ts.
    // 途中から一括で連携: put a product that is on one site only on the other one too (the
    // products page calls this per selected product). See cross-list.ts.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/cross-list$/.test(path)) {
      const id = path.split("/")[3]!;
      try {
        const body = event.body ? (JSON.parse(event.body) as { channel?: unknown; reviewFirst?: unknown }) : {};
        if (body.channel === "base") {
          const deps = newListingDeps(db, tenantId);
          const result = await addProductToBase({ db, tenantId, withBase: deps.withBase, canCall: deps.canCall }, id);
          if (result.status === "published") {
            await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "product_cross_listed", entityType: "product", entityId: id, after: { channel: "base" } });
          }
          return json(200, result);
        }
        if (body.channel === "ebay") {
          const result = await addProductToEbay(
            {
              db,
              tenantId,
              ebayConnected: async () => (await listConnectedAccountIds(db, tenantId, "ebay")).length > 0,
              baseItem: (sku) => checkBaseItemForEbay(db, tenantId, sku).catch(() => null),
              redraftStale: body.reviewFirst === true,
              requestDraft: async (productId) => {
                // One request an hour per product: pressing again while the draft is being made adds nothing.
                // reviewFirst (商品ページの「英語の出品文を作る」): the draft waits for approval, auto-publish or not.
                const reviewFirst = body.reviewFirst === true;
                const retry = `${reviewFirst ? "review" : "cross-list"}:${new Date().toISOString().slice(0, 13)}`;
                await enqueue(getQueueUrls().aiGenerate, { type: "ai_generate", tenantId, productId, retry, ...(reviewFirst ? { reviewFirst } : {}) }, `${tenantId}:ai-generate:${productId}:${retry}`);
              },
            },
            id,
          );
          return json(200, result);
        }
        return json(400, { error: "invalid_channel", message: "出品先は BASE か eBay を選んでください。" });
      } catch (err) {
        if (err instanceof CrossListError) {
          const status = err.code === "not_found" ? 404 : err.code === "base_quota" ? 429 : err.code === "base_failed" ? 502 : 409;
          return json(status, { error: err.code, message: err.message });
        }
        if (err instanceof NewListingError) return newListingErrorResponse(err);
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    // 写真から下書き on the product page: the AI drafts the title and description from the
    // product's photos and what is already written. Shown, never saved (see product-photo-draft.ts).
    if (method === "POST" && /^\/admin\/products\/[^/]+\/photo-draft$/.test(path)) {
      const id = path.split("/")[3]!;
      try {
        const body = event.body ? (JSON.parse(event.body) as { notes?: unknown }) : {};
        const input = await productPhotoDraftInput(
          {
            db,
            tenantId,
            baseItemImages: async (itemId) => {
              const base = await connectBase(db, tenantId);
              if (!base) return [];
              return (await withBaseQuota(db, base.quotaScope, () => base.adapter.getProduct(base.accessToken, itemId)))?.images ?? [];
            },
          },
          id,
          body.notes,
        );
        return await photoDraftResponse(db, tenantId, input, { actor: actorFromEvent(event), entityType: "product", entityId: id });
      } catch (err) {
        if (err instanceof ProductPhotoDraftError) return json(err.status, { error: "photo_draft", message: err.message });
        if (err instanceof BaseQuotaSpentError) return json(429, { error: "base_quota", message: err.message });
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/edit$/.test(path)) {
      const id = path.split("/")[3]!;
      const actor = actorFromEvent(event);
      try {
        const edit = validateProductEdit(event.body ? JSON.parse(event.body) : null);
        const result = await editProduct(productEditDeps(db, tenantId, actor), id, edit);
        if (result.changeId) {
          await recordAuditLog(db, {
            tenantId,
            actor,
            action: "product_edited",
            entityType: "product",
            entityId: id,
            after: { changeId: result.changeId, fields: Object.keys(result.fields), base: result.base?.status, ebay: result.ebay?.status },
          });
        }
        return json(200, result);
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    // V2 写真の並べ替え・削除 (see product-photos.ts and, for BASE, base-photo-reorder.ts).
    if (method === "POST" && /^\/admin\/products\/[^/]+\/photos$/.test(path)) {
      const id = path.split("/")[3]!;
      const actor = actorFromEvent(event);
      try {
        const edit = validatePhotoOrderEdit(event.body ? JSON.parse(event.body) : null);
        const result = await editProductPhotos(photoReorderDeps(db, tenantId, actor), id, edit);
        await recordAuditLog(db, {
          tenantId,
          actor,
          action: "product_photos_reordered",
          entityType: "product",
          entityId: id,
          before: { photos: edit.seen.length },
          after: { photos: edit.images.length, changeId: result.changeId, ebay: result.ebay?.status, base: result.base?.status },
        });
        return json(200, result);
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    // V2 写真の追加: upload slots for the browser, then one call per photo.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/photos\/(slots|add)$/.test(path)) {
      const [, , , id, , step] = path.split("/") as [string, string, string, string, string, string];
      const actor = actorFromEvent(event);
      try {
        const body = event.body ? JSON.parse(event.body) : null;
        if (step === "slots") {
          return json(200, { slots: await productPhotoSlots({ db, tenantId, storage: supabasePhotoStorage() }, id, Number(body?.count)) });
        }
        const result = await addProductPhoto(photoAddDeps(db, tenantId, actor), id, body);
        await recordAuditLog(db, {
          tenantId,
          actor,
          action: "product_photo_added",
          entityType: "product",
          entityId: id,
          before: { photos: result.images.length - 1 },
          after: { photos: result.images.length, ebay: result.ebay },
        });
        return json(200, result);
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/photos\/continue$/.test(path)) {
      const id = path.split("/")[3]!;
      try {
        return json(200, { base: await continueProductPhotos(photoReorderDeps(db, tenantId, actorFromEvent(event)), id) });
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        throw err;
      }
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/photos\/reorder$/.test(path)) {
      const job = await activeBasePhotoReorder(db, tenantId, path.split("/")[3]!);
      return json(200, { reorder: job ? { changeId: job.changeId, phase: job.phase, lastError: job.lastError, updatedAt: job.updatedAt } : null });
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/changes$/.test(path)) {
      const id = path.split("/")[3]!;
      return json(200, { changes: await listProductChanges(db, tenantId, id) });
    }

    // The eBay orders still to be sent, for the shipping list: eBay's ship-by date and anything that
    // stops the parcel; the buyers' addresses only when asked for (never stored, logged or cached).
    if (method === "GET" && path === "/admin/orders/ebay-to-ship") {
      const withAddresses = event.queryStringParameters?.addresses === "1";
      const rows = await db
        .select({ externalOrderId: orders.externalOrderId })
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.channel, "ebay"), orderStatusCondition("UNSHIPPED")))
        .orderBy(asc(orders.placedAt))
        .limit(1000);
      const ids = [...new Set(rows.map((r) => r.externalOrderId))].slice(0, 200); // four calls at most
      if (ids.length === 0) return json(200, { orders: {} });
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected", message: "先に eBay をつないでください。" });
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      try {
        const token = await getValidAccessToken(db, tenantId, adapter, accountId);
        const found: Record<string, unknown> = {};
        for (let i = 0; i < ids.length; i += 50) {
          for (const [id, { address, referenceId, ...rest }] of await adapter.getOrdersToShip(token, ids.slice(i, i + 50))) {
            found[id] = withAddresses ? { ...rest, address, referenceId } : rest;
          }
        }
        const res = json(200, { orders: found }) as { headers: Record<string, string> };
        return { ...res, headers: { ...res.headers, "Cache-Control": "no-store" } };
      } catch (err) {
        console.error("ebay orders to ship failed", { tenantId, error: err instanceof Error ? err.name : "unknown" });
        return json(502, { error: "ebay_unavailable", message: "eBay から発送の期限と発送先を読めませんでした。時間をおいてもう一度お試しください。急ぐときは eBay の注文画面で確認できます。" });
      }
    }

    // Where to send an order, read live from its site each time the seller opens it. The address is the
    // buyer's personal data: never stored, never logged, never cached (decision 107).
    if (method === "GET" && /^\/admin\/orders\/[^/]+\/ship-to$/.test(path)) {
      const orderId = path.split("/")[3]!;
      const [order] = await db
        .select({ channel: orders.channel, externalOrderId: orders.externalOrderId })
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)));
      if (!order) return json(404, { error: "order_not_found", message: "この注文が見つかりません。" });
      if (order.channel === "base") {
        try {
          const base = await connectBase(db, tenantId);
          if (!base) return json(409, { error: "base_not_connected", message: "先に BASE をつないでください。" });
          const shipTo = await withBaseQuota(db, base.quotaScope, () => base.adapter.getOrderShipTo(base.accessToken, order.externalOrderId));
          const res = json(200, shipTo) as { headers: Record<string, string> };
          return { ...res, headers: { ...res.headers, "Cache-Control": "no-store" } };
        } catch (err) {
          if (err instanceof BaseQuotaSpentError) return json(429, { error: "base_quota", message: err.message });
          console.error("base ship-to failed", { tenantId, orderId, error: err instanceof Error ? err.name : "unknown" });
          return json(502, { error: "base_unavailable", message: "BASE から発送先を読めませんでした。時間をおいてもう一度お試しください。急ぐときは BASE の管理画面で確認できます。" });
        }
      }
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected", message: "先に eBay をつないでください。" });
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      try {
        const shipTo = await adapter.getOrderShipTo(await getValidAccessToken(db, tenantId, adapter, accountId), order.externalOrderId);
        const res = json(200, shipTo) as { headers: Record<string, string> };
        return { ...res, headers: { ...res.headers, "Cache-Control": "no-store" } };
      } catch (err) {
        console.error("ebay ship-to failed", { tenantId, orderId, error: err instanceof Error ? err.name : "unknown" });
        return json(502, { error: "ebay_unavailable", message: "eBay から発送先を読めませんでした。時間をおいてもう一度お試しください。急ぐときは eBay の注文画面で確認できます。" });
      }
    }

    // After a sale: put a cancelled/returned order's units back on sale. See order-restock.ts.
    if (method === "GET" && /^\/admin\/orders\/[^/]+\/restock$/.test(path)) {
      const orderId = path.split("/")[3]!;
      try {
        return json(200, await orderRestockState(db, tenantId, orderId));
      } catch (err) {
        if (err instanceof ProductEditError) return productEditErrorResponse(err);
        throw err;
      }
    }
    if (method === "POST" && /^\/admin\/orders\/[^/]+\/restock$/.test(path)) {
      const orderId = path.split("/")[3]!;
      try {
        const body = (event.body ? JSON.parse(event.body) : {}) as { seen?: unknown };
        const result = await restockOrder(productEditDeps(db, tenantId, actorFromEvent(event)), orderId, body.seen as number);
        return json(200, result);
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    if (method === "POST" && /^\/admin\/orders\/[^/]+\/restock\/decline$/.test(path)) {
      try {
        return json(200, await declineRestock(db, tenantId, actorFromEvent(event), path.split("/")[3]!));
      } catch (err) {
        if (err instanceof ProductEditError) return productEditErrorResponse(err);
        throw err;
      }
    }

    // V2 一元管理: set the stock (BASE first, then here, then eBay). See product-stock.ts.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/stock$/.test(path)) {
      const productId = path.split("/")[3]!;
      const actor = actorFromEvent(event);
      try {
        const edit = validateStockEdit(event.body ? JSON.parse(event.body) : null);
        const result = await editStock(productEditDeps(db, tenantId, actor), productId, edit);
        if (result.changeId) {
          await recordAuditLog(db, {
            tenantId,
            actor,
            action: "product_stock_edited",
            entityType: "product",
            entityId: productId,
            before: { stock: edit.seen },
            after: { stock: edit.stock, changeId: result.changeId, base: result.base?.status, ebay: result.ebay?.status },
          });
        }
        return json(200, result);
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    // V2 履歴・復元: undo one change from the product's history (see restoreProductChange).
    if (method === "POST" && /^\/admin\/products\/[^/]+\/changes\/[^/]+\/restore$/.test(path)) {
      const [, , , productId, , changeId] = path.split("/") as string[];
      const actor = actorFromEvent(event);
      try {
        const result = await restoreProductChange(productEditDeps(db, tenantId, actor), productId!, changeId!);
        await recordAuditLog(db, {
          tenantId,
          actor,
          action: "product_change_restored",
          entityType: "product",
          entityId: productId!,
          after: { restoredChangeId: changeId, changeId: result.changeId, base: result.base?.status, ebay: result.ebay?.status },
        });
        return json(200, result);
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        throw err;
      }
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/changes\/[^/]+\/retry$/.test(path)) {
      const changeId = path.split("/")[5]!;
      const actor = actorFromEvent(event);
      try {
        const result = await retryProductChange(productEditDeps(db, tenantId, actor), changeId);
        await recordAuditLog(db, {
          tenantId,
          actor,
          action: "product_edit_retried",
          entityType: "product",
          entityId: path.split("/")[3]!,
          after: { changeId, base: result.base?.status, ebay: result.ebay?.status },
        });
        return json(200, result);
      } catch (err) {
        if (err instanceof ProductEditError || err instanceof BaseQuotaSpentError) return productEditErrorResponse(err);
        throw err;
      }
    }

    // V2 直接出品: list a new item from here, to BASE only or to BASE and eBay. See new-listing.ts.
    if (path === "/admin/new-listings" || path.startsWith("/admin/new-listings/")) {
      const parts = path.split("/"); // ["", "admin", "new-listings", id?, action?]
      const id = parts[3];
      const action = parts[4];
      const actor = actorFromEvent(event);
      try {
        if (!id) {
          if (method === "GET") {
            return json(200, { listings: (await listNewListings(db, tenantId, 30)).map((l) => newListingView(l)) });
          }
          if (method === "POST") return json(201, { listing: newListingView(await startNewListing({ db, tenantId })) });
        } else if (!/^[0-9a-f-]{36}$/i.test(id) || parts.length > 5) {
          return json(404, { error: "not_found" });
        } else if (method === "GET" && !action) {
          const row = await getNewListing(db, tenantId, id);
          if (!row) return json(404, { error: "not_found" });
          const urls = row.photos.length > 0 ? await supabasePhotoStorage().signedReadUrls(row.photos) : [];
          return json(200, { listing: newListingView(row, urls) });
        } else if (method === "POST" && !action) {
          const patch = validateNewListingPatch(event.body ? JSON.parse(event.body) : null, tenantId, id);
          return json(200, { listing: newListingView(await saveNewListing({ db, tenantId }, id, patch)) });
        } else if (method === "GET" && action === "ebay-check") {
          return json(200, { readiness: await checkListingForEbay(newListingDeps(db, tenantId), id) });
        } else if (method === "POST" && action === "ebay-answers") {
          const body = event.body ? (JSON.parse(event.body) as unknown) : {};
          return json(200, { readiness: await answerEbayQuestions(newListingDeps(db, tenantId), id, body) });
        } else if (method === "POST" && action === "photos") {
          const body = event.body ? (JSON.parse(event.body) as { count?: unknown }) : {};
          const slots = await newListingPhotoSlots({ db, tenantId, storage: supabasePhotoStorage() }, id, Number(body.count));
          return json(200, { slots });
        } else if (method === "POST" && action === "publish") {
          const result = await publishNewListing(newListingDeps(db, tenantId), id);
          if (result.status === "published") {
            await recordAuditLog(db, {
              tenantId,
              actor,
              action: "product_listed_from_app",
              entityType: "product",
              entityId: result.productId,
              after: { newListingId: id, ebay: result.ebay },
            });
          }
          return json(200, result);
        } else if (method === "POST" && action === "photo-draft") {
          // 写真から下書き: only when the seller presses the button, never on its own. The photos
          // go to the AI as short-lived links (the Worker never downloads them); the answer is
          // shown, not saved, and fills nothing the seller typed unless they choose to use it.
          const body = event.body ? (JSON.parse(event.body) as { notes?: unknown }) : {};
          const input = await photoDraftInput({ db, tenantId, storage: supabasePhotoStorage() }, id, body.notes);
          return await photoDraftResponse(db, tenantId, input, { actor, entityType: "new_listing", entityId: id });
        } else if (method === "POST" && action === "discard") {
          await discardListing({ db, tenantId, storage: supabasePhotoStorage() }, id);
          return json(200, { discarded: true });
        }
        return json(404, { error: "not_found" });
      } catch (err) {
        if (err instanceof NewListingError) return newListingErrorResponse(err);
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    // 商品説明の書き方: the shop's own layout (templates.ts, writing-style.ts in core).
    if (path === "/admin/templates/layout" || path.startsWith("/admin/templates/layout/") || path === "/admin/templates/ebay-suggestion") {
      try {
        const body = () => (event.body ? (JSON.parse(event.body) as unknown) : null);
        if (path === "/admin/templates/layout" && method === "GET") return json(200, { layout: await getLayout(db, tenantId) });
        if (path === "/admin/templates/layout" && method === "POST") {
          const saved = await saveLayout(db, tenantId, body());
          await recordAuditLog(db, {
            tenantId,
            actor: actorFromEvent(event),
            action: "listing_layout_saved",
            entityType: "listing_template",
            entityId: tenantId,
            after: { fields: saved.fields, length: saved.layout.length },
          });
          return json(200, { layout: saved });
        }
        if (path === "/admin/templates/layout" && method === "DELETE") {
          await removeLayout(db, tenantId);
          await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "listing_layout_deleted", entityType: "listing_template", entityId: tenantId });
          return json(200, { deleted: true });
        }
        if (path === "/admin/templates/layout/from-sample" && method === "POST") return json(200, layoutFromPasted(body()));
        if (path === "/admin/templates/layout/apply" && method === "POST") return json(200, await applyLayout(db, tenantId, body()));
        if (path === "/admin/templates/layout/learn" && method === "GET") return json(200, await learnLayoutFromShop(db, tenantId));
        if (path === "/admin/templates/layout/proposals" && method === "GET") return json(200, { proposals: await layoutProposals(db, tenantId) });
        if (path === "/admin/templates/ebay-suggestion" && method === "GET") {
          // One read of the shop's eBay inventory (up to 100 listings): its own English text.
          const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
          if (!accountId) return json(409, { error: "ebay_not_connected", message: "eBay が接続されていません。設定から eBay を接続してください。" });
          const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
          const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
          const page = await adapter.listProducts(accessToken, {});
          return json(200, suggestEbayTemplate(page.items.map((i) => ({ sku: i.externalId, descriptionHtml: i.descriptionHtml }))));
        }
        return json(404, { error: "not_found" });
      } catch (err) {
        if (err instanceof TemplateError) {
          const status = err.code === "not_found" ? 404 : err.code === "invalid" ? 400 : 409;
          return json(status, { error: err.code, message: err.message, ...(err.problems.length ? { problems: err.problems } : {}) });
        }
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    // V2 専用テンプレート: the shop's fixed text per channel (and eBay category). See templates.ts.
    if (path === "/admin/templates" || path.startsWith("/admin/templates/")) {
      const id = path.split("/")[3];
      try {
        if (!id && method === "GET") {
          return json(200, { templates: (await listListingTemplates(db, tenantId)).filter(isTemplateRow).map(templateView) });
        }
        if (id === "suggestion" && method === "GET") return json(200, await suggestBaseTemplate(db, tenantId));
        if (!id && method === "POST") {
          const input = validateTemplateInput(event.body ? JSON.parse(event.body) : null);
          const row = await saveTemplate(db, tenantId, input);
          await recordAuditLog(db, {
            tenantId,
            actor: actorFromEvent(event),
            action: "listing_template_saved",
            entityType: "listing_template",
            entityId: row.id,
            after: { channel: row.channel, ebayCategoryId: row.ebayCategoryId, length: row.body.length },
          });
          return json(200, { template: templateView(row) });
        }
        if (id && /^[0-9a-f-]{36}$/i.test(id) && path.split("/").length === 4 && method === "DELETE") {
          await removeTemplate(db, tenantId, id);
          await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "listing_template_deleted", entityType: "listing_template", entityId: id });
          return json(200, { deleted: true });
        }
        return json(404, { error: "not_found" });
      } catch (err) {
        if (err instanceof TemplateError) {
          const status = err.code === "not_found" ? 404 : err.code === "invalid" ? 400 : 409;
          return json(status, { error: err.code, message: err.message, ...(err.problems.length ? { problems: err.problems } : {}) });
        }
        if (err instanceof SyntaxError) return json(400, { error: "invalid_json" });
        throw err;
      }
    }

    // Archive a sold product to free its slot under the plan's managed-product limit, or
    // bring it back. Never deletes the product, its listings or its orders; a product with
    // stock left (still for sale somewhere) cannot be archived.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/(archive|unarchive)$/.test(path)) {
      const [, , , id, action] = path.split("/") as [string, string, string, string, "archive" | "unarchive"];
      if (action === "archive") {
        const result = await archiveProduct(db, tenantId, id);
        if (!result.ok) return json(result.error === "not_found" ? 404 : 409, result);
        if (!result.alreadyArchived) {
          await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "product_archived", entityType: "product", entityId: id });
        }
        return json(200, { status: "archived" });
      }
      const billing = await getTenantBillingStatus(db, tenantId);
      const limit = getPlanLimits(billing?.plan ?? "standard").maxProducts;
      const result = await unarchiveProduct(db, tenantId, id, limit);
      if (!result.ok) return json(result.error === "not_found" ? 404 : 409, result);
      await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "product_unarchived", entityType: "product", entityId: id });
      return json(200, { status: result.restoredStatus });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/approve-ebay-listing$/.test(path)) {
      const id = path.split("/")[3]!;
      const [ebayListing] = await db
        .select()
        .from(channelListings)
        .where(
          and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, id), eq(channelListings.channel, "ebay")),
        )
        .limit(1);
      if (!ebayListing) return json(404, { error: "no_ebay_draft_for_product" });
      if (ebayListing.status === "published") return json(409, { error: "already_published" });
      const asked = JSON.parse(event.body || "{}") as { publishAt?: unknown; draftId?: unknown } | null;
      const when = parsePublishAt(asked?.publishAt, new Date());
      if (!when.ok) return json(400, { error: "invalid_publish_at", message: when.message });
      // Only English the seller has read goes on eBay: the screen says which draft it showed.
      // Absent when several are approved at once from the list, which shows no English.
      const seenDraftId = asked?.draftId ?? null;
      if (seenDraftId !== null && !(typeof seenDraftId === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(seenDraftId))) {
        return json(400, { error: "invalid_draft_id" });
      }
      const content = await contentToApprove(db, tenantId, id, seenDraftId);
      if (content.changed) {
        return json(409, {
          error: "draft_changed",
          message: "この画面を開いたあとに、英語の文が作り直されました。まだ eBay に出していません。新しい文を確かめて、もう一度承認してください。",
        });
      }

      // Without profit settings the screens have no price to show unless the draft holds one:
      // nothing goes on eBay at a price nobody saw (decision 172).
      if (!(await getProfitPolicy(db, tenantId))) {
        const [draft] = await db
          .select({ suggestedPriceUsd: aiListingDraft.suggestedPriceUsd })
          .from(aiListingDraft)
          .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
          .orderBy(desc(aiListingDraft.createdAt))
          .limit(1);
        if (!draft?.suggestedPriceUsd) {
          return json(409, {
            error: "price_not_set",
            message: "eBay で売る値段が決まっていません。「確認待ち」で値段を入れるか、「プラン・各種設定」の「価格設定」で手数料と利益を決めてください。",
          });
        }
      }

      // Photos uploaded while this service was on eBay's Sandbox live only there: send BASE's
      // copies of the same photos to the real eBay instead, or say why the listing can't go.
      let photos: Awaited<ReturnType<typeof movePhotosOffEbaySandbox>>;
      try {
        photos = await movePhotosOffEbaySandbox(sandboxPhotoDeps(db, tenantId, id));
      } catch (err) {
        if (err instanceof BaseQuotaSpentError) return json(503, { error: "base_quota", message: err.message });
        throw err;
      }
      if (photos.kind === "blocked") return json(409, { error: "photos_only_on_ebay_sandbox", message: photos.message });
      if (photos.kind === "replaced") {
        await recordAuditLog(db, {
          tenantId,
          actor: actorFromEvent(event),
          action: "product_photos_moved_off_ebay_sandbox",
          entityType: "product",
          entityId: id,
          after: { photos: photos.count },
        });
      }

      const queues = getQueueUrls();
      const approvedContent = content.key;
      // It was waiting with this fee shown: approving it accepts that amount, and no more.
      const acceptedFee = listingFeeAskedAbout(ebayListing.lastError);
      const publish = { type: "ebay_publish" as const, tenantId, productId: id, ...(approvedContent ? { approvedContent } : {}), ...(acceptedFee !== null ? { acceptedFeeUsdCents: acceptedFee } : {}) };
      if (when.at) {
        await schedulePublish(db, publish, when.at);
      } else {
        await enqueue(queues.ebaySync, publish, `${tenantId}:ebay-publish:${id}`);
        await cancelScheduledPublish(db, tenantId, id); // now takes the place of a time chosen before
      }

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: when.at ? "ebay_listing_publish_scheduled" : "ebay_listing_publish_approved",
        entityType: "product",
        entityId: id,
        ...(when.at ? { after: { publishAt: when.at.toISOString() } } : {}),
      });

      return json(202, when.at ? { status: "publish_scheduled", publishAt: when.at.toISOString() } : { status: "publish_queued" });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/cancel-scheduled-listing$/.test(path)) {
      const id = path.split("/")[3]!;
      if (!(await cancelScheduledPublish(db, tenantId, id))) {
        return json(409, { error: "not_scheduled", message: "この予約はもうありません。eBay に出し始めたかもしれません。画面を読み込み直してください。" });
      }
      await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "ebay_listing_schedule_canceled", entityType: "product", entityId: id });
      return json(200, { status: "schedule_canceled" });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/approve-shopify-listing$/.test(path)) {
      const id = path.split("/")[3]!;
      const [shopifyListing] = await db
        .select()
        .from(channelListings)
        .where(
          and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, id), eq(channelListings.channel, "shopify")),
        )
        .limit(1);
      if (!shopifyListing) return json(404, { error: "no_shopify_draft_for_product" });
      if (shopifyListing.status === "published") return json(409, { error: "already_published" });

      const queues = getQueueUrls();
      await enqueue(queues.shopifySync, { type: "shopify_publish", tenantId, productId: id }, `${tenantId}:shopify-publish:${id}`);

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "shopify_listing_publish_approved",
        entityType: "product",
        entityId: id,
      });

      return json(202, { status: "publish_queued" });
    }

    // Surfaces the exact same required-aspects check ebay-sync-worker runs at actual
    // publish time (findMissingRequiredAspects/applyStandardAspectFallbacks in
    // packages/core), but *before* the human clicks approve rather than only after an
    // async publish job has already failed. Read-only; never blocks approval itself --
    // the admin UI decides what to do with a non-empty missingAspects list.
    if (method === "GET" && /^\/admin\/products\/[^/]+\/preflight-check$/.test(path)) {
      const id = path.split("/")[3]!;
      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product" });

      const primaryCategory = draft.categoryCandidates[0];
      if (!primaryCategory) return json(200, { missingAspects: [], categoryId: null, condition: null });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const appAccessToken = await adapter.getApplicationAccessToken();
      const requiredAspects = await adapter.getRequiredItemAspects(appAccessToken, primaryCategory.ebayCategoryId);
      const [owner] = await db
        .select({ merchantAspects: productMaster.merchantAspects })
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      // Same as publish: the merchant's own entries count (see ebay-sync-worker).
      const itemSpecifics = applyStandardAspectFallbacks(mergeMerchantAspects(draft.itemSpecifics, owner?.merchantAspects), requiredAspects);
      const missingAspects = findMissingRequiredAspects(itemSpecifics, requiredAspects);

      const condition = await checkConditionForCategory(db, adapter, primaryCategory.ebayCategoryId, draft.condition);

      return json(200, { categoryId: primaryCategory.ebayCategoryId, missingAspects, condition });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/draft-condition$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as { condition?: string };
      const parsed = ItemCondition.safeParse(body.condition);
      if (!parsed.success) return json(400, { error: "invalid_condition", validValues: ItemCondition.options });

      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product" });

      await saveCondition(db, tenantId, actorFromEvent(event), draft, parsed.data);

      return json(200, { productId: id, condition: parsed.data });
    }

    // Lets a human fill in a required eBay item specific the AI draft left blank (the
    // guardrail in packages/ai correctly refuses to invent a value it has no real source
    // for -- see applyStandardAspectFallbacks's own doc comment on why only Brand gets an
    // automatic "Unbranded" fallback). Mirrors draft-condition's shape; only ever adds or
    // corrects entries the human explicitly provides, never removes ones it doesn't mention.
    // The seller's word is final: it is kept with the product (productMaster.merchantAspects),
    // which is what publishing sends over the draft's and what a regenerated draft starts
    // from. The description's own "Brand: X" line follows; other sentences that still name
    // the old value are reported back (oldValuesInText), never rewritten.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/draft-item-specifics$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as { itemSpecifics?: Record<string, string | null> };
      if (!body.itemSpecifics || typeof body.itemSpecifics !== "object") {
        return json(400, { error: "itemSpecifics_required" });
      }

      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product" });

      try {
        const plan = await planAspects(db, tenantId, id, draft, body.itemSpecifics);
        await saveAspects(db, tenantId, actorFromEvent(event), id, draft, plan);
        return json(200, { productId: id, itemSpecifics: plan.itemSpecifics, stillInText: oldValuesInText(draft.titleEn ?? "", plan.descriptionHtmlEn, plan.corrections) });
      } catch (err) {
        if (err instanceof DetailsRefused) return json(err.status, err.body);
        throw err;
      }
    }

    // The same two for a listing that is on eBay: saved and sent there together (decision 178).
    if (method === "POST" && /^\/admin\/products\/[^/]+\/live-details$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = (JSON.parse(event.body || "{}") ?? {}) as { itemSpecifics?: unknown; condition?: unknown };
      if (!(await isEbayPublished(db, tenantId, id))) {
        return json(409, { error: "not_on_ebay", message: "この商品は、今 eBay に出ていません。画面を読み込み直してください。" });
      }
      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product", message: "この商品の英語の出品文がこのサービスに無いため、ここからは変えられません。eBay の画面で変えてください。" });

      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      try {
        const saved = await changeLiveDetails(
          db,
          {
            tenantId,
            actor: actorFromEvent(event),
            rules: {
              requiredAspects: async (categoryId) => adapter.getRequiredItemAspects(await adapter.getApplicationAccessToken(), categoryId),
              checkCondition: (categoryId, condition) => checkConditionForCategory(db, adapter, categoryId, condition),
            },
          },
          id,
          draft,
          body,
        );
        await productEditDeps(db, tenantId, actorFromEvent(event)).enqueueEbayUpdate(id, null);
        return json(202, { status: "update_queued", ...saved });
      } catch (err) {
        if (err instanceof DetailsRefused) return json(err.status, err.body);
        throw err;
      }
    }

    // --- AI出品下書き画面: the review queue's own list + KPI row. Scoped to products still
    // in "ai_generated" status (not yet approved) -- once approved, a product moves on to
    // active/sold_out and drops out of this queue, matching the page's own purpose ("レビュ
    // ー待ちの下書きを確認・承認する"), not a general history of every draft ever generated
    // (that's what 監査ログ is for). ---
    // V14.4 review queue ("確認待ち"): products the rule engine could not list from the
    // merchant's own data and AI did not complete, each with the reasons in Japanese.
    if (method === "GET" && path === "/admin/listing-holds") {
      const holds = await listListingHolds(db, tenantId);
      // eBay's choices for each missing aspect, from the cache the worker filled when it
      // found them missing -- no eBay call here. Missing from the cache: free text input.
      const specsByCategory = new Map<string, ItemAspectSpec[] | undefined>();
      for (const h of holds) {
        if (h.ebayCategoryId && h.missingAspects.length > 0 && !specsByCategory.has(h.ebayCategoryId)) {
          specsByCategory.set(h.ebayCategoryId, await readTaxonomyCache<ItemAspectSpec[]>(db, aspectSpecsCacheKey(h.ebayCategoryId)));
        }
      }
      return json(200, {
        holds: holds.map((h) => {
          const specs = h.ebayCategoryId ? specsByCategory.get(h.ebayCategoryId) : undefined;
          return {
            productId: h.productId,
            live: h.live,
            sku: h.sku,
            title: h.title,
            image: h.images?.[0] ?? null,
            gaps: h.gaps,
            gapLabels: h.gaps.map((g) => RULE_GAP_LABELS[g as RuleGap] ?? g),
            missingAspects: h.missingAspects,
            ebayCategoryId: h.ebayCategoryId,
            merchantAspects: h.merchantAspects ?? {},
            aspectOptions: h.missingAspects.map((name) => {
              const spec = specs?.find((a) => a.name === name);
              return { name, selectionOnly: spec?.selectionOnly ?? false, values: spec?.values ?? [] };
            }),
            reason: h.reason,
            updatedAt: h.updatedAt.toISOString(),
          };
        }),
      });
    }

    // The merchant's item specifics for one product (確認待ち: an eBay-required aspect their
    // BASE text does not state). Checked against eBay's list for a selection-only aspect,
    // saved on the product, and the product is evaluated again at once.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/aspects$/.test(path)) {
      const id = path.split("/")[3]!;
      let body: { aspects?: unknown };
      try {
        body = JSON.parse(event.body ?? "{}") as { aspects?: unknown };
      } catch {
        return json(400, { error: "invalid_json" });
      }
      const [hold] = await db
        .select({ ebayCategoryId: listingHolds.ebayCategoryId })
        .from(listingHolds)
        .where(and(eq(listingHolds.tenantId, tenantId), eq(listingHolds.productId, id)))
        .limit(1);
      const specs = hold?.ebayCategoryId ? ((await readTaxonomyCache<ItemAspectSpec[]>(db, aspectSpecsCacheKey(hold.ebayCategoryId))) ?? null) : null;
      const check = validateMerchantAspects(body?.aspects, specs);
      if (!check.ok) return json(400, { error: "invalid_aspects", details: check.errors });
      const saved = await setMerchantAspects(db, tenantId, id, check.aspects);
      if (!saved) return json(404, { error: "product_not_found" });
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "merchant_aspects_updated",
        entityType: "product",
        entityId: id,
        after: { aspects: check.aspects },
      });
      let requeued = false;
      if (hold) {
        const retry = new Date().toISOString();
        await enqueue(getQueueUrls().aiGenerate, { type: "ai_generate", tenantId, productId: id, retry }, `${tenantId}:ai-generate:${id}:aspects:${retry}`);
        requeued = true;
      }
      return json(requeued ? 202 : 200, { aspects: saved, requeued });
    }

    // Evaluate a held product again (after the merchant fixed BASE, added an AI key, or the
    // AI allowance reset). The retry token makes it a new evaluation, not a cached replay.
    if (method === "POST" && /^\/admin\/listing-holds\/[^/]+\/retry$/.test(path)) {
      const id = path.split("/")[3]!;
      const [product] = await db
        .select({ id: productMaster.id })
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });
      const retry = new Date().toISOString();
      await enqueue(getQueueUrls().aiGenerate, { type: "ai_generate", tenantId, productId: id, retry }, `${tenantId}:ai-generate:${id}:retry:${retry}`);
      await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "listing_hold_retry_requested", entityType: "product", entityId: id });
      return json(202, { status: "queued" });
    }

    if (method === "GET" && path === "/admin/drafts") {
      const needsReviewOnly = event.queryStringParameters?.status === "needs_review";
      const sortAsc = event.queryStringParameters?.sort === "created_asc";
      const from = parseJstDate(event.queryStringParameters?.from);
      const to = parseJstDate(event.queryStringParameters?.to);
      const words = searchWords(event.queryStringParameters?.q);

      // Bounded the same way /admin/products is (limit 200, no pagination) -- a review
      // queue of pending AI drafts is expected to stay small; this is the size a normal
      // catalog's ai_generated backlog looks like, not the full product catalog.
      const pendingProducts = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.status, "ai_generated")))
        .orderBy(desc(productMaster.updatedAt))
        .limit(200);
      const productById = new Map(pendingProducts.map((p) => [p.id, p]));

      // One row per product -- the most recent draft, in case a product has been
      // regenerated more than once. selectDistinctOn requires its own ORDER BY to start
      // with the DISTINCT ON column(s) (a Postgres requirement, not a drizzle quirk).
      const latestDrafts = pendingProducts.length
        ? await db
            .selectDistinctOn([aiListingDraft.productId])
            .from(aiListingDraft)
            .where(and(eq(aiListingDraft.tenantId, tenantId), inArray(aiListingDraft.productId, [...productById.keys()])))
            .orderBy(aiListingDraft.productId, desc(aiListingDraft.createdAt))
        : [];

      let rows = latestDrafts
        .map((draft) => {
          const product = productById.get(draft.productId);
          if (!product) return null;
          return { draft, product };
        })
        .filter((r): r is { draft: (typeof latestDrafts)[number]; product: (typeof pendingProducts)[number] } => r !== null);

      if (needsReviewOnly) rows = rows.filter((r) => r.draft.needsHumanReview);
      if (from) rows = rows.filter((r) => r.draft.createdAt >= from);
      if (to) rows = rows.filter((r) => r.draft.createdAt.getTime() < to.getTime() + DAY_MS);
      if (words.length > 0) rows = rows.filter((r) => matchesSearch([r.product.title, r.product.sku, r.draft.titleEn], words));
      rows.sort((a, b) => (sortAsc ? 1 : -1) * (a.draft.createdAt.getTime() - b.draft.createdAt.getTime()));

      // KPI row: independent of the filters above, same "stays constant while the list
      // below is filtered" design as the products page's KPI row.
      const todayStart = startOfJstDay(new Date());
      const [reviewPending, needsFixRows, publishedTodayRow] = await Promise.all([
        countProductsByStatus(db, tenantId, "ai_generated"),
        Promise.resolve(latestDrafts.filter((d) => d.needsHumanReview).length),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(channelListings)
          .where(
            and(
              eq(channelListings.tenantId, tenantId),
              eq(channelListings.channel, "ebay"),
              eq(channelListings.status, "published"),
              gte(channelListings.lastSyncedAt, todayStart),
            ),
          ),
      ]);
      const avgConfidence =
        latestDrafts.length > 0
          ? Math.round(
              (latestDrafts.reduce((sum, d) => sum + draftConfidenceScore(d.confidenceFlags), 0) / latestDrafts.length) * 10,
            ) / 10
          : 0;

      const reserved = await scheduledPublishes(db, tenantId, rows.map((r) => r.product.id));
      return json(200, {
        drafts: rows.map(({ draft, product }) => ({
          publishAt: reserved.get(product.id)?.at.toISOString() ?? null,
          id: draft.id,
          productId: product.id,
          title: product.title,
          sku: product.sku,
          images: product.images,
          categoryLabel: draft.categoryCandidates[0]?.label ?? null,
          confidenceScore: draftConfidenceScore(draft.confidenceFlags),
          needsHumanReview: draft.needsHumanReview,
          sourceMismatch: draftFreshness(draft, product) === "stale",
          // V14.4: "rules" (no AI used) or "ai"; V16 "translation" (rules + AI phrase translation); null before V14.4 (AI).
          generationSource: draft.generationSource ?? "ai",
          createdAt: draft.createdAt.toISOString(),
        })),
        kpi: {
          reviewPending,
          needsFix: needsFixRows,
          publishedToday: publishedTodayRow[0]?.count ?? 0,
          avgConfidence,
        },
      });
    }

    // AI出品下書き画面 (item request): lets a human correct the AI's suggested USD price
    // before approval -- mirrors draft-condition's shape exactly. Stored in cents like the
    // column itself (suggested_price_usd_cents); the request body is dollars, matching what
    // every other USD-cents field in this API already accepts from the frontend.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/draft-price$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as { suggestedPriceUsd?: number };
      if (typeof body.suggestedPriceUsd !== "number" || !Number.isFinite(body.suggestedPriceUsd) || body.suggestedPriceUsd <= 0) {
        return json(400, { error: "invalid_price" });
      }
      const priceUsdCents = Math.round(body.suggestedPriceUsd * 100);

      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product" });
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });

      // V15: a merchant-entered price is honoured by the profit guard (only ever raised to
      // the profit floor) and supersedes any earlier automatic reprice of this listing.
      await db
        .update(aiListingDraft)
        .set({ suggestedPriceUsd: priceUsdCents, priceSetBy: "merchant", ...draftBasisForNewPrice(draft, product) })
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draft.id)));
      await clearAutoReprice(db, tenantId, id);

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "ai_draft_price_corrected",
        entityType: "ai_listing_draft",
        entityId: draft.id,
        before: { suggestedPriceUsdCents: draftPriceCents(draft, product) },
        after: { suggestedPriceUsdCents: priceUsdCents },
      });

      // Cents, like every other read of this same column (e.g. GET /admin/products/{id}'s
      // raw draft.suggestedPriceUsd) -- the request body above is dollars (a human-facing
      // input field), but every value this API returns over the wire for this column stays
      // in the column's real unit so the frontend divides by 100 in exactly one place.
      return json(200, { productId: id, suggestedPriceUsdCents: priceUsdCents });
    }

    // AI出品下書き画面: the SEO keyword chips are fully replaced by whatever list the
    // operator saves (unlike draft-item-specifics' merge-by-key semantics) -- there's no
    // stable "key" to merge keyword entries by, and the frontend always sends its own
    // current, complete chip list back.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/draft-seo-keywords$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as { seoKeywords?: unknown };
      if (!Array.isArray(body.seoKeywords) || !body.seoKeywords.every((k) => typeof k === "string")) {
        return json(400, { error: "seoKeywords_required" });
      }
      const seoKeywords = [...new Set(body.seoKeywords.map((k) => k.trim()).filter(Boolean))];

      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product" });

      await db.update(aiListingDraft).set({ seoKeywords }).where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draft.id)));

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "ai_draft_seo_keywords_corrected",
        entityType: "ai_listing_draft",
        entityId: draft.id,
        before: { seoKeywords: draft.seoKeywords },
        after: { seoKeywords },
      });

      return json(200, { productId: id, seoKeywords });
    }

    // AI出品下書き画面: free-text internal note ("作業メモ") -- never sent to eBay, purely
    // for the admin team. No before/after diff worth recording in the audit log (unlike the
    // other draft-* routes' structured fields, an arbitrary text note isn't meaningfully
    // diffable there), so this just updates the row.
    if (method === "POST" && /^\/admin\/products\/[^/]+\/draft-notes$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as { internalNotes?: string | null };
      if (body.internalNotes !== null && typeof body.internalNotes !== "string") {
        return json(400, { error: "internalNotes_required" });
      }

      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product" });

      const internalNotes = body.internalNotes?.trim() || null;
      await db.update(aiListingDraft).set({ internalNotes }).where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draft.id)));

      return json(200, { productId: id, internalNotes });
    }

    if (method === "GET" && path === "/admin/sync-errors") {
      const resolvedOnly = event.queryStringParameters?.resolved === "true";
      const productId = event.queryStringParameters?.productId;
      // A "photos too small" error the product's photos no longer bear out is closed first,
      // so the seller is never told to replace photos that are fine (decision 94).
      if (!resolvedOnly) await resolveOutdatedPhotoErrors(db, tenantId).catch((err) => console.error("outdated photo errors", err));
      return json(200, { syncErrors: await listSyncErrors(db, tenantId, { resolved: resolvedOnly, productId }) });
    }

    if (method === "GET" && /^\/admin\/sync-errors\/[^/]+$/.test(path)) {
      const found = await getSyncError(db, tenantId, path.split("/")[3]!);
      return found ? json(200, found) : json(404, { error: "not_found" });
    }

    if (method === "POST" && /^\/admin\/sync-errors\/[^/]+\/retry$/.test(path)) {
      const id = path.split("/")[3]!;
      const result = await retrySyncError(db, tenantId, id);
      if (result !== "queued") return json(RETRY_ERROR_STATUS[result], { error: result });

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "sync_error_retried",
        entityType: "sync_error",
        entityId: id,
      });

      return json(202, { status: "retry_queued" });
    }

    // The merchant marks an error as dealt with (e.g. an old failure that no longer
    // happens): it leaves the to-do list and the badge. Nothing is retried or changed.
    if (method === "POST" && /^\/admin\/sync-errors\/[^/]+\/resolve$/.test(path)) {
      const id = path.split("/")[3]!;
      if ((await closeSyncError(db, tenantId, id)) === 0) return json(404, { error: "not_found" });
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "sync_error_resolved",
        entityType: "sync_error",
        entityId: id,
      });
      return json(200, { status: "resolved" });
    }

    // Ops diagnostic, no frontend UI: when a SKU fails to publish with an opaque eBay error,
    // this surfaces the raw inventory_item/offer lookups createListing() itself makes, so
    // which specific call is failing (and eBay's exact response) is visible without guessing
    // from the adapter's single bundled error message.
    if (method === "GET" && path === "/admin/ebay/debug/offer-state") {
      const sku = event.queryStringParameters?.sku;
      if (!sku) return json(400, { error: "sku_required" });
      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const state = await adapter.debugOfferState(accessToken, sku);
      return json(200, state);
    }

    // Ops diagnostic, no frontend UI: eBay's own Account API answer for what's actually
    // blocking a SELLING_PRIVILEGE_REQUIRED (errorId 25002) rejection, which Seller Hub's own
    // task list can show as fully complete while the Third-Party API still rejects every
    // publish -- this calls eBay directly instead of guessing from the adapter's one bundled
    // error message.
    if (method === "GET" && path === "/admin/ebay/debug/payments-program") {
      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const state = await adapter.getPaymentsProgramOnboarding(accessToken);
      return json(200, state);
    }

    if (method === "GET" && path === "/admin/ebay/location") {
      // Confirmed live: a seller who already registered their ship-from address directly
      // in eBay's own Seller Hub has a real location sitting on their account already --
      // this platform has no way to know that short of asking eBay, and re-collecting the
      // address through onboarding would just create a redundant second one. Always check
      // here first; only fall back to collecting an address (POST, below) when eBay itself
      // reports none.
      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });

      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const [locations, [tenant]] = await Promise.all([
        adapter.listInventoryLocations(accessToken),
        db.select({ current: tenants.ebayLocationKey }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
      ]);
      return json(200, { locations: locations.map((l) => ({ ...l, usable: isPublishableLocation(l) })), current: tenant?.current ?? null });
    }

    if (method === "POST" && path === "/admin/ebay/location") {
      const body = JSON.parse(event.body ?? "{}") as {
        merchantLocationKey?: string;
        address?: EbayInventoryLocationAddress;
      };

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });

      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);

      // Never a duplicate: a place already on the seller's eBay account is reused. The one the
      // seller picked, or the first eBay accepts a listing from when an address was typed.
      const places = await adapter.listInventoryLocations(accessToken);
      const usable = places.filter(isPublishableLocation);
      const picked = body.merchantLocationKey && !body.address;
      const existing = picked ? usable.find((l) => l.merchantLocationKey === body.merchantLocationKey) : usable[0];
      if (picked && !existing) return json(409, { error: "location_not_usable", message: "この発送元は、eBay で止められているか、国や郵便番号がありません。別の発送元を選んでください。" });
      if (existing) {
        await db.update(tenants).set({ ebayLocationKey: existing.merchantLocationKey }).where(eq(tenants.id, tenantId));
        return json(200, { merchantLocationKey: existing.merchantLocationKey, reused: true });
      }

      if (!body.merchantLocationKey || !body.address || !isPublishableAddress(body.address)) {
        return json(400, { error: "merchantLocationKey_and_address_required" });
      }

      // A key already taken by a place eBay would refuse (no country, switched off) is left alone.
      const taken = new Set(places.map((l) => l.merchantLocationKey));
      let locationKey = body.merchantLocationKey;
      for (let n = 2; taken.has(locationKey); n++) locationKey = `${body.merchantLocationKey}-${n}`;
      await adapter.createInventoryLocation(accessToken, locationKey, body.address);
      await db.update(tenants).set({ ebayLocationKey: locationKey }).where(eq(tenants.id, tenantId));

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "ebay_inventory_location_created",
        entityType: "ebay_location",
        entityId: locationKey,
      });

      return json(201, { merchantLocationKey: locationKey, reused: false });
    }

    // 出品の設定は、お店が eBay ですでに作ってある送料・支払い・返品の設定から選ぶ (decision 98).
    // GET reads them from eBay (read only) with the current choice; PATCH saves a choice after
    // checking each id against the seller's own list again.
    if ((method === "GET" || method === "PATCH") && path === "/admin/ebay/policies") {
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      let policies: Awaited<ReturnType<typeof adapter.listBusinessPolicies>>;
      try {
        policies = await adapter.listBusinessPolicies(accessToken);
      } catch (err) {
        return json(502, { error: "ebay_policies_unreadable", message: (err as Error).message.slice(0, 500) });
      }

      if (method === "GET") {
        const [current] = await db
          .select({
            fulfillmentPolicyId: tenants.ebayFulfillmentPolicyId,
            paymentPolicyId: tenants.ebayPaymentPolicyId,
            returnPolicyId: tenants.ebayReturnPolicyId,
          })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1);
        // The seller may have changed the setting on eBay since: the prices go by what was read now.
        const used = policies.fulfillment.find((x) => x.id === current?.fulfillmentPolicyId);
        if (used) await saveEbayBuyerShipping(db, tenantId, used.id, buyerShippingOf(used.services).usdCents);
        return json(200, {
          ...policies,
          fulfillment: policies.fulfillment.map((x) => ({ ...x, buyerPays: buyerShippingOf(x.services) })),
          selected: current ?? { fulfillmentPolicyId: null, paymentPolicyId: null, returnPolicyId: null },
        });
      }

      const body = JSON.parse(event.body ?? "{}") as { fulfillmentPolicyId?: unknown; paymentPolicyId?: unknown; returnPolicyId?: unknown };
      const pick = <T extends { id: string }>(list: T[], id: unknown) => (typeof id === "string" ? list.find((x) => x.id === id) : undefined);
      const fulfillment = pick(policies.fulfillment, body.fulfillmentPolicyId);
      const payment = pick(policies.payment, body.paymentPolicyId);
      const returns = pick(policies.return, body.returnPolicyId);
      if (!fulfillment || !payment || !returns) return json(400, { error: "unknown_policy" });

      await db
        .update(tenants)
        .set({ ebayFulfillmentPolicyId: fulfillment.id, ebayPaymentPolicyId: payment.id, ebayReturnPolicyId: returns.id })
        .where(eq(tenants.id, tenantId));
      await saveEbayBuyerShipping(db, tenantId, fulfillment.id, buyerShippingOf(fulfillment.services).usdCents);
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "ebay_business_policies_selected",
        entityType: "ebay_account",
        entityId: accountId,
        after: {
          fulfillment: { id: fulfillment.id, name: fulfillment.name },
          payment: { id: payment.id, name: payment.name },
          return: { id: returns.id, name: returns.name },
        },
      });
      return json(200, { fulfillmentPolicyId: fulfillment.id, paymentPolicyId: payment.id, returnPolicyId: returns.id });
    }

    if (method === "POST" && path === "/admin/ebay/policies") {
      // Idempotent: onboarding's own copy warns that re-running this duplicates the
      // policies on eBay's side, but nothing previously enforced that -- a second click
      // (or a second visit to this step after a reload, since policiesDone was a
      // client-only flag) created a second set every time. Persisted ids let this reuse
      // the existing ones instead of ever calling eBay's create endpoints twice.
      const [existing] = await db
        .select({
          ebayFulfillmentPolicyId: tenants.ebayFulfillmentPolicyId,
          ebayPaymentPolicyId: tenants.ebayPaymentPolicyId,
          ebayReturnPolicyId: tenants.ebayReturnPolicyId,
        })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (existing?.ebayFulfillmentPolicyId) {
        return json(200, {
          fulfillmentPolicyId: existing.ebayFulfillmentPolicyId,
          paymentPolicyId: existing.ebayPaymentPolicyId,
          returnPolicyId: existing.ebayReturnPolicyId,
          alreadyConfigured: true,
        });
      }

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });

      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      await adapter.optInToBusinessPolicies(accessToken);
      const [fulfillmentPolicyId, paymentPolicyId, returnPolicyId] = await Promise.all([
        adapter.createFulfillmentPolicy(accessToken, "Standard Shipping"),
        adapter.createPaymentPolicy(accessToken, "Standard Payment"),
        adapter.createReturnPolicy(accessToken, "30 Day Returns"),
      ]);

      await db
        .update(tenants)
        .set({
          ebayFulfillmentPolicyId: fulfillmentPolicyId,
          ebayPaymentPolicyId: paymentPolicyId,
          ebayReturnPolicyId: returnPolicyId,
        })
        .where(eq(tenants.id, tenantId));

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "ebay_business_policies_created",
        entityType: "ebay_account",
        entityId: accountId,
      });

      return json(201, { fulfillmentPolicyId, paymentPolicyId, returnPolicyId });
    }

    if (method === "GET" && path === "/admin/ebay/inventory-item") {
      const sku = event.queryStringParameters?.sku;
      if (!sku) return json(400, { error: "sku_required" });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });

      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const item = await adapter.getRawInventoryItem(accessToken, sku);
      return json(200, { item });
    }

    if (method === "GET" && path === "/admin/ebay/offer") {
      const sku = event.queryStringParameters?.sku;
      if (!sku) return json(400, { error: "sku_required" });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });

      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const offer = await adapter.getRawOffer(accessToken, sku);
      return json(200, { offer });
    }

    if (method === "POST" && path === "/admin/ebay/webhook-setup") {
      const body = JSON.parse(event.body ?? "{}") as { topicId?: string; alertEmail?: string };
      if (!body.topicId || !body.alertEmail) return json(400, { error: "topicId_and_alertEmail_required" });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      if (!creds.webhookVerificationToken) return json(409, { error: "webhookVerificationToken_not_configured" });

      const baseEndpoint = process.env.EBAY_WEBHOOK_ENDPOINT_URL;
      if (!baseEndpoint) return json(500, { error: "EBAY_WEBHOOK_ENDPOINT_URL_not_configured" });
      // Production-readiness fix: this used to register every tenant's destination at the
      // exact same bare URL, which gave ebay-webhook's handleNotification no way to tell
      // tenants apart (it was hardcoded to BOOTSTRAP_TENANT_ID). Same per-tenant signed-token
      // pattern as /admin/ebay/platform-notification-setup below -- ebay-webhook's
      // handleChallenge/handleNotification both read this {token} path segment now.
      const token = signWebhookDestinationToken(creds.clientSecret, tenantId);
      const endpoint = `${baseEndpoint}/${token}`;

      const adapter = createEbayAdapter(creds);
      // LISTING (and other USER-scoped topics) require the connected seller's own OAuth
      // token carrying sell.listing[.read] -- an app-level client_credentials token gets a
      // generic "Internal error" (errorId 2003) instead of a clear scope-denied response.
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      const userAccessToken = await getValidAccessToken(db, tenantId, adapter, accountId);

      await adapter.updateNotificationConfig(userAccessToken, body.alertEmail);
      const { destinationId } = await adapter.createNotificationDestination(
        userAccessToken,
        "AI EC Platform",
        endpoint,
        creds.webhookVerificationToken,
      );
      const { subscriptionId } = await adapter.createNotificationSubscription(userAccessToken, body.topicId, destinationId);

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "ebay_webhook_subscribed",
        entityType: "ebay_account",
        entityId: destinationId,
        after: { topicId: body.topicId, subscriptionId },
      });

      return json(201, { destinationId, subscriptionId });
    }

    // Whether this shop has asked eBay to tell it the moment something sells (the latest
    // successful setup below). Without it, eBay sales are still found by the per-minute poll.
    if (method === "GET" && path === "/admin/ebay/platform-notification-status") {
      const [row] = await db
        .select({ createdAt: auditLog.createdAt })
        .from(auditLog)
        .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "ebay_platform_notification_subscribed")))
        .orderBy(desc(auditLog.createdAt))
        .limit(1);
      // Turned on for an eBay account this tenant has since switched away from: off for the new one.
      const [switched] = row
        ? await db
            .select({ createdAt: auditLog.createdAt })
            .from(auditLog)
            .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "ebay_account_switched")))
            .orderBy(desc(auditLog.createdAt))
            .limit(1)
        : [];
      const enabled = Boolean(row) && !(switched && switched.createdAt >= row!.createdAt);
      return json(200, { enabled, enabledAt: enabled ? row!.createdAt : null });
    }

    if (method === "POST" && path === "/admin/ebay/platform-notification-setup") {
      const body = JSON.parse(event.body ?? "{}") as { alertEmail?: string };
      if (!body.alertEmail) return json(400, { error: "alertEmail_required" });

      const endpointBase = process.env.EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL;
      if (!endpointBase) return json(500, { error: "EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL_not_configured" });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      // Requires this application's App ID to already be allow-listed by eBay for
      // OAuth-based Platform Notifications delivery -- see subscribeToFixedPriceTransactionNotifications.
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      const userAccessToken = await getValidAccessToken(db, tenantId, adapter, accountId);

      // Round 14 hardening ("eBay Platform Notification abuse対策" + "BOOTSTRAP_TENANT_ID
      //固定もマルチテナント設計上見直してください"): this delivery mechanism has no
      // per-request signature scheme at all, and its payload carries no tenant hint --
      // registering a per-tenant signed token in the destination URL itself is what fixes
      // both. eBay will faithfully re-POST to this exact URL (path segment and all) on
      // every future notification, so this mints it once here and the token verifies
      // (never expires -- there's no round trip to bound the age of) for the life of the
      // subscription.
      const token = signWebhookDestinationToken(creds.clientSecret, tenantId);
      const endpoint = `${endpointBase}/${token}`;

      await adapter.subscribeToFixedPriceTransactionNotifications(userAccessToken, endpoint, body.alertEmail);

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "ebay_platform_notification_subscribed",
        entityType: "ebay_account",
        entityId: accountId,
        after: { eventType: "FixedPriceTransaction" },
      });

      return json(201, { eventType: "FixedPriceTransaction" });
    }

    if (method === "GET" && path === "/admin/ebay/notification-topics") {
      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const appAccessToken = await adapter.getApplicationAccessToken();
      const topics = await adapter.listNotificationTopics(appAccessToken);
      return json(200, { topics });
    }

    if (method === "GET" && path === "/admin/ebay/unmanaged-listings") {
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      return json(200, await unmanagedListings(db, tenantId, {
        list: (cursor) => adapter.listProducts(accessToken, { cursor }),
        state: async (sku) => (await adapter.getListingState(accessToken, sku)).state,
      }));
    }

    // The shop's live eBay listings this service does not manage, made on eBay's own site
    // included (one eBay read a page, nothing written). See ebay-site-listings.ts.
    if (method === "GET" && path === "/admin/ebay/site-listings") {
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected", message: "先に eBay をつないでください。" });
      const page = Math.min(125, Math.max(1, Math.trunc(Number(event.queryStringParameters?.page)) || 1));
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      const port = { list: async (n: number) => adapter.listActiveSiteListings(await getValidAccessToken(db, tenantId, adapter, accountId), n) };
      try {
        return json(200, await ebaySiteListings(db, tenantId, port, page));
      } catch (err) {
        console.error("ebay site listings failed", { tenantId, error: err instanceof Error ? err.message.slice(0, 500) : String(err) });
        return json(502, { error: "ebay_unavailable", message: "eBay の出品を読めませんでした。時間をおいてもう一度お試しください。" });
      }
    }

    // The product's real eBay page and the photos eBay is showing, read live from eBay
    // (two GETs, nothing written). channel_listings.external_id is the SKU, not the public
    // item number, so the page URL can only come from eBay's own offer record.
    if (method === "GET" && /^\/admin\/products\/[^/]+\/ebay-page$/.test(path)) {
      const id = path.split("/")[3]!;
      const [product] = await db
        .select({ images: productMaster.images, imageSizes: productMaster.imageSizes })
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });
      const [listing] = await db
        .select({ externalId: channelListings.externalId, status: channelListings.status, sentUsdCents: channelListings.lastSyncedPriceUsdCents, publishedAt: channelListings.publishedAt })
        .from(channelListings)
        .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, id), eq(channelListings.channel, "ebay")))
        .limit(1);
      if (!listing?.externalId) return json(200, { linked: false });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      let snap;
      try {
        const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
        snap = await adapter.getListingSnapshot(accessToken, listing.externalId);
      } catch (err) {
        console.error("ebay-page lookup failed", { tenantId, productId: id, error: err instanceof Error ? err.message : String(err) });
        return json(502, { error: "ebay_unavailable" });
      }
      const baseImages = product.images ?? [];
      // The photos the sync sends: BASE's, less any eBay may refuse (ebayImagePlan).
      const plan = ebayImagePlan(baseImages, product.imageSizes);
      // Told only while it is on sale at one clear dollar price that this service did not send.
      const shown = snap.pageUrl && snap.price?.currency === "USD" && snap.price.cents > 0 ? snap.price.cents : null;
      const changed = listing.status === "published" && shown !== null && listing.sentUsdCents != null && shown !== listing.sentUsdCents;
      return json(200, {
        linked: true,
        sku: listing.externalId,
        status: listing.status,
        listingId: snap.listingId,
        pageUrl: snap.pageUrl,
        offerStatus: snap.offerStatus,
        priceChanged: changed ? { ebayUsdCents: shown, sentUsdCents: listing.sentUsdCents } : null,
        ebayImageCount: snap.imageUrls.length,
        baseImageCount: baseImages.length,
        sellersOwn: listing.publishedAt === null,
        photosMatchBase: snap.imageUrls.length === plan.use.length && snap.imageUrls.every((u, i) => u === plan.use[i]),
        skippedImageCount: plan.tooSmall.length + plan.overLimit.length,
        skippedImagesNote: ebayImagePlanNote(plan) ?? null,
      });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/link-ebay-listing$/.test(path)) {
      const id = path.split("/")[3]!;
      const [product] = await db
        .select({ id: productMaster.id })
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });
      const { externalId } = JSON.parse(event.body || "{}") as { externalId?: unknown };
      if (typeof externalId !== "string" || !externalId) return json(400, { error: "externalId_required" });
      const [accountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      if (!accountId) return json(409, { error: "no_ebay_account_connected" });
      const adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      const refused = await linkEbayListing(db, tenantId, actorFromEvent(event), id, externalId, async (sku) => (await adapter.getListingState(accessToken, sku)).state);
      if (refused) return json(refused.status, { error: refused.error });
      const stock = await matchStockAfterLink(db, tenantId, actorFromEvent(event), id, {
        read: (sku) => adapter.getInventory(accessToken, sku),
        write: (sku, quantity) => adapter.setInventory(accessToken, sku, quantity),
      });
      return json(201, { productId: id, externalId, stock });
    }

    if (method === "GET" && path === "/admin/ebay/category-suggestions") {
      const q = event.queryStringParameters?.q;
      if (!q) return json(400, { error: "q_required" });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const appAccessToken = await adapter.getApplicationAccessToken();
      const suggestions = await adapter.suggestCategories(appAccessToken, q);

      return json(200, { suggestions });
    }

    if (method === "GET" && path === "/admin/ebay/required-aspects") {
      const categoryId = event.queryStringParameters?.categoryId;
      if (!categoryId) return json(400, { error: "categoryId_required" });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const appAccessToken = await adapter.getApplicationAccessToken();
      const requiredAspects = await adapter.getRequiredItemAspects(appAccessToken, categoryId);

      return json(200, { categoryId, requiredAspects });
    }

    if (method === "GET" && path === "/admin/ebay/condition-policies") {
      const categoryId = event.queryStringParameters?.categoryId;
      if (!categoryId) return json(400, { error: "categoryId_required" });

      const creds = await getAppCredentials<EbayAppCredentials>("ebay");
      const adapter = createEbayAdapter(creds);
      const appAccessToken = await adapter.getApplicationAccessToken();
      const conditions = await adapter.getConditionPolicies(appAccessToken, categoryId);

      return json(200, { categoryId, conditions });
    }

    if (method === "GET" && path === "/admin/base/product") {
      const itemId = event.queryStringParameters?.itemId;
      if (!itemId) return json(400, { error: "itemId_required" });

      const creds = await getAppCredentials<{ clientId: string; clientSecret: string }>("base");
      const adapter = new BaseAdapter(creds);
      const [accountId] = await listConnectedAccountIds(db, tenantId, "base");
      if (!accountId) return json(409, { error: "no_base_account_connected" });
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);

      const product = await adapter.getProduct(accessToken, itemId);
      return json(200, { product });
    }

    if (method === "GET" && path === "/admin/sync/confidence") {
      const channel = event.queryStringParameters?.channel;
      if (!channel) return json(400, { error: "channel_required" });
      const windowHours = event.queryStringParameters?.windowHours
        ? Number(event.queryStringParameters.windowHours)
        : undefined;

      const confidence = await computeSyncConfidence(db, tenantId, channel, windowHours);
      return json(200, confidence);
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/dynamic-safety-stock$/.test(path)) {
      const id = path.split("/")[3]!;
      const channel = event.queryStringParameters?.channel ?? "ebay";

      const recommendation = await computeDynamicSafetyStock(db, tenantId, id, channel);
      return json(200, recommendation);
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/sync-trace$/.test(path)) {
      // Item #1 of the third hardening round ("同期原因追跡"): merges inventory_events,
      // audit_log, and sync_errors for this product into one chronological timeline, so
      // "why did inventory go from 3 to 2" is answerable without cross-referencing three
      // separate admin queries by hand.
      const id = path.split("/")[3]!;
      const limit = event.queryStringParameters?.limit ? Number(event.queryStringParameters.limit) : undefined;
      const trace = await traceSyncHistory(db, tenantId, id, limit);
      return json(200, trace);
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/stockout-risk$/.test(path)) {
      // Item #5 of the second hardening round ("予測型在庫制御"): shows the same
      // stockout-risk prediction resolveSafetyStockBuffer already applies during sync,
      // so an operator can see *why* a product's public quantity was cut further.
      const id = path.split("/")[3]!;
      const risk = await predictStockoutRisk(db, tenantId, id);
      return json(200, risk);
    }

    // Heuristic keyword scan for cross-border shipping red flags (lithium batteries,
    // CITES-restricted materials, liquids/food, weapons/replicas, magnets) -- see
    // assessCustomsRisk's own doc comment (@ai-ec/core) for exactly what this is and isn't.
    // Scans both this product's own Japanese source text and, when one exists, the
    // AI-generated English listing draft -- a keyword only present in the English draft
    // (e.g. the AI translating "充電式" as "rechargeable lithium battery") still fires.
    if (method === "GET" && /^\/admin\/products\/[^/]+\/customs-risk$/.test(path)) {
      const id = path.split("/")[3]!;
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });

      const [draft] = await db
        .select({ titleEn: aiListingDraft.titleEn, descriptionHtmlEn: aiListingDraft.descriptionHtmlEn })
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);

      const result = assessCustomsRisk({
        title: product.title,
        descriptionJa: product.descriptionJa,
        descriptionEn: draft ? `${draft.titleEn} ${draft.descriptionHtmlEn}` : null,
        material: product.material,
      });
      return json(200, result);
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/dynamic-price$/.test(path)) {
      // Item #4 of the third hardening round ("価格の動的整合"). Preview only -- never
      // writes anything, and never touches suggestedPriceUsd (only used as a *fallback*
      // when the AI draft has no price of its own). Query params let an operator try a
      // hypothetical shipping/margin without first persisting it via pricing-config below;
      // omitted params fall back to this product's saved config, then the platform default.
      const id = path.split("/")[3]!;
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });
      // computeDynamicPrice marks up the product's own acquisition cost (仕入れ値), never its
      // BASE selling price -- a product synced before cost entry existed, or one whose cost
      // simply hasn't been entered yet, has no meaningful markup to compute until it is.
      if (product.costJpy === null) return json(409, { error: "cost_not_set" });

      const fx = await fetchFxRate();
      const tenantDefaults = await resolveTenantPricingDefaults(db, tenantId, fx.fxRateUsdPerJpy);
      const shippingUsd = event.queryStringParameters?.shippingUsd
        ? Number(event.queryStringParameters.shippingUsd)
        : product.shippingCostUsdCents !== null
          ? product.shippingCostUsdCents / 100
          : tenantDefaults.shippingUsd;

      let targetMarginRatio: number;
      let marginBaselineSource: string | null = null;
      let marginAdjustmentReason: string | null = null;
      if (event.queryStringParameters?.targetMarginRatio) {
        targetMarginRatio = Number(event.queryStringParameters.targetMarginRatio);
      } else if (product.targetMarginBasisPoints !== null) {
        targetMarginRatio = product.targetMarginBasisPoints / 10000;
      } else if (tenantDefaults.hasExplicitTenantDefault) {
        targetMarginRatio = tenantDefaults.targetMarginRatio;
      } else {
        const learned = await resolveLearnedMarginRatio(db, tenantId, product, fx.fxRateUsdPerJpy);
        targetMarginRatio = learned.targetMarginRatio;
        marginBaselineSource = learned.baselineSource;
        marginAdjustmentReason = learned.adjustmentReason;
      }

      const price = computeDynamicPrice({
        costJpy: product.costJpy,
        fxRateUsdPerJpy: fx.fxRateUsdPerJpy,
        shippingUsd,
        targetMarginRatio,
      });
      return json(200, { ...price, fxSource: fx.source, marginBaselineSource, marginAdjustmentReason });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/apply-dynamic-price$/.test(path)) {
      // Commercial-readiness follow-up to the dynamic-price preview above: actually pushes
      // the recommended price to eBay, instead of leaving the operator to update it by hand.
      // Reuses the exact same path a normal content edit takes (writing suggestedPriceUsd
      // onto the AI draft, then an "ebay_update" sync job) rather than calling the eBay
      // adapter directly here, so the update still goes through ebay-sync-worker's existing
      // safety net (finalSafetyCheckForUpdate, price-anomaly detection, auto-rollback).
      // With price settings, the price is the target they give: the worker would lift anything
      // under their floor, so another figure here would not be what eBay gets.
      const id = path.split("/")[3]!;
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });
      const [ebayListing] = await db
        .select()
        .from(channelListings)
        .where(
          and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, id), eq(channelListings.channel, "ebay")),
        )
        .limit(1);
      if (!ebayListing?.externalId || ebayListing.status !== "published") {
        return json(409, { error: "not_published_to_ebay" });
      }

      const [draft] = await db
        .select()
        .from(aiListingDraft)
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, id)))
        .orderBy(desc(aiListingDraft.createdAt))
        .limit(1);
      if (!draft) return json(404, { error: "no_draft_for_product", message: "この商品の英語の出品文がこのサービスに無いため、ここからは価格を変えられません。eBay の画面で変えてください。" });

      // Either the calculated price the seller was shown, or one of their own (decision 177).
      const { shownUsdCents: shown, ownUsdCents: own } = (JSON.parse(event.body || "{}") ?? {}) as { shownUsdCents?: unknown; ownUsdCents?: unknown };
      if (own !== undefined && !(typeof own === "number" && Number.isInteger(own) && own > 0 && own <= MAX_PRICE_USD_CENTS)) {
        return json(400, { error: "invalid_price", message: "値段は、0より大きいドルの数字で入れてください。" });
      }

      let suggestedPriceUsdCents: number;
      const policy = await getProfitPolicy(db, tenantId);
      if (policy) {
        const [fxQuote, guardProduct] = await Promise.all([getFxQuote(db), loadGuardProduct(db, tenantId, product)]);
        const r = computePriceBands(policy, guardProduct, fxQuote, new Date());
        if (!r.ok) {
          return json(409, { error: "price_undecided", message: `価格を計算できません（${r.reasons.map((x) => PRICE_HOLD_LABELS[x]).join("、")}）。` });
        }
        // Under the floor the worker would send the floor: not the price the seller agreed to.
        if (typeof own === "number" && own < r.bands.floorUsdCents) {
          return json(409, {
            error: "price_below_floor",
            message: `決めておいた最低の利益を下回るため、$${(r.bands.floorUsdCents / 100).toFixed(2)} より安くはできません。`,
          });
        }
        suggestedPriceUsdCents = typeof own === "number" ? own : r.bands.targetUsdCents;
      } else if (typeof own === "number") {
        suggestedPriceUsdCents = own;
      } else {
        if (product.costJpy === null) return json(409, { error: "cost_not_set", message: "仕入れ値が入っていないため、価格を計算できません。" });
        const fx = await fetchFxRate();
        const tenantDefaults = await resolveTenantPricingDefaults(db, tenantId, fx.fxRateUsdPerJpy);
        const shippingUsd = product.shippingCostUsdCents !== null ? product.shippingCostUsdCents / 100 : tenantDefaults.shippingUsd;
        const targetMarginRatio =
          product.targetMarginBasisPoints !== null
            ? product.targetMarginBasisPoints / 10000
            : tenantDefaults.hasExplicitTenantDefault
              ? tenantDefaults.targetMarginRatio
              : (await resolveLearnedMarginRatio(db, tenantId, product, fx.fxRateUsdPerJpy)).targetMarginRatio;
        const price = computeDynamicPrice({
          costJpy: product.costJpy,
          fxRateUsdPerJpy: fx.fxRateUsdPerJpy,
          shippingUsd,
          targetMarginRatio,
        });
        suggestedPriceUsdCents = Math.round(price.recommendedPriceUsd * 100);
      }

      // The seller agreed to the price on the screen; the exchange rate may have moved since.
      if (own === undefined && shown !== undefined && shown !== suggestedPriceUsdCents) {
        return json(409, {
          error: "price_moved",
          message: `為替などが変わり、今の計算では $${(suggestedPriceUsdCents / 100).toFixed(2)} です。まだ変えていません。画面を読み込み直して確かめてください。`,
        });
      }

      await db
        .update(aiListingDraft)
        .set({ suggestedPriceUsd: suggestedPriceUsdCents, priceSetBy: "merchant", ...draftBasisForNewPrice(draft, product) })
        .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draft.id)));
      await clearAutoReprice(db, tenantId, id);
      // Agreed to with BASE's price as it is now: a big change there no longer holds this one.
      // Not while the English waits to be written again: eBay sells at the old price until then,
      // and the daily check would put a price of its own in place of the one agreed to.
      // One stopped as a loss goes on sale again too: this price is not under the floor.
      const swung = detectPriceAnomaly(ebayListing.lastSyncedPriceJpy, product.priceJpy).anomalous;
      if (draftFreshness(draft, product) !== "stale" && (swung || ebayListing.pausedReason)) {
        await db
          .update(channelListings)
          .set({ ...(swung ? { lastSyncedPriceJpy: product.priceJpy } : {}), pausedReason: null, updatedAt: new Date() })
          .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.id, ebayListing.id)));
      }

      const queues = getQueueUrls();
      await enqueue(
        queues.ebaySync,
        { type: "ebay_update", tenantId, productId: id },
        `${tenantId}:ebay-update:${id}:apply-price-${suggestedPriceUsdCents}`,
      );

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "dynamic_price_applied",
        entityType: "product",
        entityId: id,
        before: { suggestedPriceUsd: draftPriceCents(draft, product) },
        after: { suggestedPriceUsd: suggestedPriceUsdCents },
      });

      return json(202, { status: "update_queued", priceUsd: suggestedPriceUsdCents / 100 });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/pricing-config$/.test(path)) {
      // Persists this product's own shipping-cost/margin overrides for the dynamic price
      // calculator above (and for the fallback price computed at actual publish/update
      // time) -- null clears an override back to the platform default.
      const id = path.split("/")[3]!;
      const body = event.body ? (JSON.parse(event.body) as { shippingCostUsd?: number | null; targetMarginRatio?: number | null }) : {};
      const values: Record<string, number | null | undefined> = {};
      if ("shippingCostUsd" in body) values.shippingCostUsdCents = amountOrNull(body.shippingCostUsd, 100);
      if ("targetMarginRatio" in body) values.targetMarginBasisPoints = amountOrNull(body.targetMarginRatio, 10000);
      if (Object.values(values).some((v) => v === undefined)) return json(400, INVALID_AMOUNT);
      if (Object.keys(values).length === 0) return json(400, NOTHING_TO_CHANGE);
      const [updated] = await db
        .update(productMaster)
        .set(values)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .returning({ id: productMaster.id });
      if (!updated) return json(404, { error: "product_not_found" });

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "pricing_config_updated",
        entityType: "product",
        entityId: id,
        after: values,
      });
      return json(200, { updated: true });
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/reconstruct-inventory$/.test(path)) {
      // Preview only -- never writes. Item #3 ("状態再構築"): shows what the event history
      // says quantity should be, vs. what's currently stored, without touching either.
      const id = path.split("/")[3]!;
      const preview = await reconstructInventory(db, tenantId, id);
      return json(200, preview);
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/reconstruct-inventory$/.test(path)) {
      // Applies the recomputed quantity, but only if reconstructInventory found real drift
      // -- always a human-triggered admin action, never automatic (see applyReconstructedInventory).
      const id = path.split("/")[3]!;
      const result = await applyReconstructedInventory(db, tenantId, id);

      if (result.applied) {
        await recordAuditLog(db, {
          tenantId,
          actor: actorFromEvent(event),
          action: "inventory_reconstructed",
          entityType: "product",
          entityId: id,
          before: { quantity: result.currentQuantity },
          after: { quantity: result.reconstructedQuantity, eventsReplayed: result.eventsReplayed },
        });
        // A live eBay listing still shows the old number: without this it stayed that way.
        if (await isEbayPublished(db, tenantId, id)) {
          await productEditDeps(db, tenantId, actorFromEvent(event)).enqueueEbayUpdate(id, null);
        }
        // The corrected quantity directly addresses whatever this product's open
        // inventory_drift row(s) were reporting -- resolve them rather than leaving a
        // stale error sitting in the list after the operator just fixed its root cause.
        await db
          .update(syncErrors)
          .set({ resolved: true })
          .where(
            and(
              eq(syncErrors.tenantId, tenantId),
              eq(syncErrors.productId, id),
              eq(syncErrors.errorCode, "inventory_drift"),
              eq(syncErrors.resolved, false),
            ),
          );
      }

      return json(200, result);
    }

    if (method === "GET" && path === "/admin/audit-log") {
      const { limit: asked, product } = event.queryStringParameters ?? {};
      const limit = Number(asked);
      return json(200, { auditLog: await listShopAuditLog(db, tenantId, { ...(Number.isInteger(limit) && limit > 0 ? { limit: Math.min(limit, 200) } : {}), ...(product !== undefined ? { productId: product } : {}) }) });
    }

    // --- Commercial-features round: Order model (item #1) ---

    if (method === "GET" && path === "/admin/orders") {
      const channelRaw = event.queryStringParameters?.channel;
      const channelFilter = channelRaw === "base" || channelRaw === "ebay" ? channelRaw : undefined;
      const from = parseJstDate(event.queryStringParameters?.from);
      const to = parseJstDate(event.queryStringParameters?.to);
      const limit = Math.min(200, Math.max(1, Number(event.queryStringParameters?.limit) || 50));
      const offset = Math.max(0, Number(event.queryStringParameters?.offset) || 0);
      const profitStatusRaw = event.queryStringParameters?.profitStatus;
      const profitStatus =
        profitStatusRaw === "finalized" || profitStatusRaw === "unfinalized" || profitStatusRaw === "below_average" || profitStatusRaw === "cost_missing"
          ? profitStatusRaw
          : undefined;

      const conditions = [eq(orders.tenantId, tenantId)];
      const statusCondition = orderStatusCondition(event.queryStringParameters?.status);
      if (statusCondition) conditions.push(statusCondition);
      if (channelFilter) conditions.push(eq(orders.channel, channelFilter));
      if (from) conditions.push(gte(orders.placedAt, from));
      if (to) conditions.push(lt(orders.placedAt, new Date(to.getTime() + DAY_MS)));
      if (profitStatus === "finalized") conditions.push(isNotNull(orders.profitFinalizedAt));
      else if (profitStatus === "unfinalized") conditions.push(isNull(orders.profitFinalizedAt));
      else if (profitStatus === "cost_missing") conditions.push(isNull(orders.costJpy), ne(orders.status, "CANCELLED")); // isCostMissing
      const typed = searchCondition([productMaster.title, productMaster.sku, orders.externalOrderId], event.queryStringParameters?.q);
      if (typed) conditions.push(typed);
      const whereClause = and(...conditions);

      const [usdPerJpy, recentOrdersForBaseline, shortages] = await Promise.all([
        currentFxRate(),
        // 直近200件(現在のフィルタとは無関係)を「平均的な利益率」の基準として使う -- 現在
        // 表示中のページだけから平均を取ると、フィルタで絞るたびに基準自体が動いてしまう。
        db.select().from(orders).where(eq(orders.tenantId, tenantId)).orderBy(desc(orders.placedAt)).limit(200),
        openShortages(db, tenantId),
      ]);

      // Revenue never changes after an order is placed (it's the buyer's paid price), so it's
      // always safe to recompute live -- only the cost/profit side is frozen at finalization.
      // This lets a finalized order still get a real, consistent margin figure here (finalized_
      // net_profit_usd_cents / this same live revenue) instead of one being unavailable.
      function marginBasisPointsFor(order: typeof orders.$inferSelect): number | null {
        // Without the cost every order would look like 100%, and pull the average up for the rest.
        if (!countsAsSale(order) || isCostMissing(order)) return null;
        const live = getLiveOrderProfit(order, usdPerJpy);
        if (!order.profitFinalizedAt) return live.profitMarginBasisPoints;
        return live.revenueUsdCents > 0 ? Math.round(((order.finalizedNetProfitUsdCents ?? 0) / live.revenueUsdCents) * 10000) : null;
      }

      const baselineMargins = recentOrdersForBaseline.map((o) => marginBasisPointsFor(o)).filter((m): m is number => m !== null);
      const avgMarginBasisPoints =
        baselineMargins.length > 0 ? Math.round(baselineMargins.reduce((a, b) => a + b, 0) / baselineMargins.length) : null;
      // "Below average" needs a minimum gap (5 percentage points), not just "any margin under
      // the mean" -- half of any distribution is below its own average by definition, and
      // flagging that would make the signal meaningless.
      const BELOW_AVERAGE_GAP_BPS = 500;

      function shortageFor(order: typeof orders.$inferSelect) {
        const s = shortages.get(order.productId);
        return s?.waiting.some((o) => o.id === order.id) ? s : null;
      }

      function enrich(r: { order: typeof orders.$inferSelect; product: typeof productMaster.$inferSelect | null }) {
        const live = getLiveOrderProfit(r.order, usdPerJpy);
        const sold = countsAsSale(r.order);
        const marginBasisPoints = marginBasisPointsFor(r.order);
        return {
          ...r.order,
          product: r.product,
          ddp: assessDdpRequirement({
            channel: r.order.channel,
            shipToCountryCode: r.order.shipToCountryCode,
            salePriceUsdCents: r.order.salePriceUsdCents,
            quantity: r.order.quantity,
            placedAt: r.order.placedAt,
          }),
          profit: {
            finalized: Boolean(r.order.profitFinalizedAt),
            revenueUsdCents: live.revenueUsdCents,
            costUsdCents: sold ? live.costUsdCents : 0,
            netProfitUsdCents: !sold ? 0 : r.order.profitFinalizedAt ? (r.order.finalizedNetProfitUsdCents ?? 0) : live.netProfitUsdCents,
            profitMarginBasisPoints: marginBasisPoints,
            costMissing: isCostMissing(r.order),
            priceMissing: isPriceMissing(r.order),
          },
          // Only on the orders that wait for an item: the sent and closed ones are not in question.
          shortage: shortageFor(r.order),
          belowAverageMargin:
            avgMarginBasisPoints !== null && marginBasisPoints !== null && marginBasisPoints < avgMarginBasisPoints - BELOW_AVERAGE_GAP_BPS,
        };
      }

      // The orders table only has product_id -- every other order-management screen this
      // platform has (commerce-dashboard, product detail) already joins in sku/title/images
      // for display, so the standalone order list does the same rather than making the
      // frontend show a bare UUID or fire one lookup per row. A left join, not inner -- an
      // order whose product was since deleted must still appear rather than silently vanish.
      let enriched: ReturnType<typeof enrich>[];
      let total: number;

      if (profitStatus === "below_average") {
        // belowAverageMargin isn't a stored column -- it's computed from a baseline average
        // that itself ignores the current filters, so it can't be pushed into the SQL WHERE
        // like the other filters are. Fetch every order matching the other filters, compute
        // it in memory, then filter and paginate that list here instead of in Postgres --
        // otherwise `total`/pagination would reflect the unfiltered count while the visible
        // page silently showed only the handful of rows that happened to match.
        const allMatching = await db
          .select({ order: orders, product: productMaster })
          .from(orders)
          .leftJoin(productMaster, eq(productMaster.id, orders.productId))
          .where(whereClause)
          .orderBy(desc(orders.placedAt));
        const allEnriched = allMatching.map((r) => enrich(r)).filter((r) => r.belowAverageMargin);
        total = allEnriched.length;
        enriched = allEnriched.slice(offset, offset + limit);
      } else {
        const [rows, totalRows] = await Promise.all([
          db
            .select({ order: orders, product: productMaster })
            .from(orders)
            .leftJoin(productMaster, eq(productMaster.id, orders.productId))
            .where(whereClause)
            .orderBy(desc(orders.placedAt))
            .limit(limit)
            .offset(offset),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(orders)
            .leftJoin(productMaster, eq(productMaster.id, orders.productId))
            .where(whereClause),
        ]);
        enriched = rows.map((r) => enrich(r));
        total = totalRows[0]?.count ?? 0;
      }

      return json(200, {
        orders: enriched,
        total,
        avgProfitMarginBasisPoints: avgMarginBasisPoints,
        // Shared conversion rate this response's own per-row `profit` figures were computed
        // with -- returned so the frontend can derive further JPY breakdowns (fees, shipping)
        // from the same order fields using the identical rate, rather than guessing one back
        // out of already-rounded USD figures.
        usdPerJpy,
      });
    }

    // KPI row + charts for the redesigned 注文管理 page. Every card is a trailing-24h vs.
    // previous-24h comparison (matching the "前日比" badges in the design), whatever days are
    // chosen (?from=&to=): those scope the two charts below (orderRange).
    if (method === "GET" && path === "/admin/orders/summary") {
      const now = new Date();
      const range = orderRange(event.queryStringParameters ?? {}, now);
      const last24hStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const prev24hStart = new Date(now.getTime() - 48 * 60 * 60 * 1000);

      const usdPerJpy = await currentFxRate();
      const placed = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, tenantId),
            or(
              and(gte(orders.placedAt, range.start), lt(orders.placedAt, range.end)),
              gte(orders.placedAt, prev24hStart),
              // A return is usually asked for long after the order was placed.
              gte(orders.returnRequestedAt, prev24hStart),
            ),
          ),
        );
      const relevantOrders = placed.filter(countsAsSale);

      function usdCentsToJpy(cents: number): number {
        return Math.round(cents / 100 / usdPerJpy);
      }

      const profitByOrderId = new Map(
        relevantOrders.map((order) => {
          const live = getLiveOrderProfit(order, usdPerJpy);
          return [
            order.id,
            {
              revenueUsdCents: live.revenueUsdCents,
              netProfitUsdCents: order.profitFinalizedAt ? (order.finalizedNetProfitUsdCents ?? 0) : live.netProfitUsdCents,
              costJpy: isPriceMissing(order) ? 0 : (order.costJpy ?? 0) * order.quantity,
              feesUsdCents: isPriceMissing(order) ? 0 : (order.ebayFeeUsdCents ?? 0) + (order.paymentFeeUsdCents ?? 0),
              shippingJpy: isPriceMissing(order) ? 0 : (order.shippingCostJpy ?? 0),
            },
          ];
        }),
      );
      const profitFor = (o: (typeof relevantOrders)[number]) => profitByOrderId.get(o.id)!;

      function summarizeWindow(rows: typeof relevantOrders) {
        let revenueUsdCents = 0;
        let netProfitUsdCents = 0;
        let ebayRevenueUsdCents = 0;
        for (const o of rows) {
          const p = profitFor(o);
          revenueUsdCents += p.revenueUsdCents;
          netProfitUsdCents += p.netProfitUsdCents;
          if (o.channel === "ebay") ebayRevenueUsdCents += p.revenueUsdCents;
        }
        return {
          orderCount: rows.length,
          revenueJpy: usdCentsToJpy(revenueUsdCents),
          ebayRevenueJpy: usdCentsToJpy(ebayRevenueUsdCents),
          netProfitJpy: usdCentsToJpy(netProfitUsdCents),
          profitMarginBasisPoints: revenueUsdCents > 0 ? Math.round((netProfitUsdCents / revenueUsdCents) * 10000) : null,
        };
      }

      const last24hOrders = relevantOrders.filter((o) => o.placedAt >= last24hStart);
      const prev24hOrders = relevantOrders.filter((o) => o.placedAt >= prev24hStart && o.placedAt < last24hStart);
      // A return "happening" in a window is measured by returnRequestedAt (when the buyer
      // actually asked for one), not placedAt (when the original sale happened, possibly
      // long before) -- a return count keyed on sale date would miss returns of older orders.
      const last24hReturnCount = relevantOrders.filter((o) => o.returnRequestedAt && o.returnRequestedAt >= last24hStart).length;
      const prev24hReturnCount = relevantOrders.filter(
        (o) => o.returnRequestedAt && o.returnRequestedAt >= prev24hStart && o.returnRequestedAt < last24hStart,
      ).length;

      const last24h = { ...summarizeWindow(last24hOrders), returnCount: last24hReturnCount };
      const prev24h = { ...summarizeWindow(prev24hOrders), returnCount: prev24hReturnCount };

      // Percentage change for counts/amounts; a percentage-POINT difference (not a relative
      // %) for a figure that's already itself a percentage (profitMarginBasisPoints); and a
      // plain integer difference for returnCount, since a relative "% change" of "2 vs 3
      // returns" reads as noise, not signal, at this small a scale.

      const rangeOrders = relevantOrders.filter((o) => o.placedAt >= range.start && o.placedAt < range.end);

      const byDay = new Map(
        Array.from({ length: range.days }, (_, i) => [jstDate(new Date(range.start.getTime() + i * DAY_MS)), { base: 0, ebay: 0, orderCount: 0 }]),
      );
      for (const o of rangeOrders) {
        const day = byDay.get(jstDate(o.placedAt))!;
        day[o.channel === "ebay" ? "ebay" : "base"] += profitFor(o).revenueUsdCents;
        day.orderCount += 1;
      }
      const trend = [...byDay].map(([date, d]) => ({ date, baseRevenueJpy: usdCentsToJpy(d.base), ebayRevenueJpy: usdCentsToJpy(d.ebay), orderCount: d.orderCount }));

      // The note about orders without a cost opens the list of the whole period asked for, so it
      // counts those before the charts start as well.
      let costMissingBefore = 0;
      if (range.askedFrom) {
        const [before] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(orders)
          .where(
            and(
              eq(orders.tenantId, tenantId),
              gte(orders.placedAt, range.askedFrom),
              lt(orders.placedAt, range.start),
              isNull(orders.costJpy),
              ne(orders.status, "CANCELLED"), // isCostMissing
            ),
          );
        costMissingBefore = before?.count ?? 0;
      }

      // 5-category channel breakdown chart. 利益 also reflects ad spend/FX cost/return
      // amount (computeOrderProfit's other cost lines), which aren't broken out as their own
      // bars here -- so 売上-原価-手数料-送料 will not exactly equal 利益 for a channel that
      // has any of those; documented in the response itself rather than silently mismatched.
      function channelBreakdown(channel: string) {
        const rows = rangeOrders.filter((o) => o.channel === channel);
        let revenueUsdCents = 0;
        let costJpy = 0;
        let feesUsdCents = 0;
        let shippingJpy = 0;
        let netProfitUsdCents = 0;
        for (const o of rows) {
          const p = profitFor(o);
          revenueUsdCents += p.revenueUsdCents;
          costJpy += p.costJpy;
          feesUsdCents += p.feesUsdCents;
          shippingJpy += p.shippingJpy;
          netProfitUsdCents += p.netProfitUsdCents;
        }
        return {
          revenueJpy: usdCentsToJpy(revenueUsdCents),
          costJpy,
          feesJpy: usdCentsToJpy(feesUsdCents),
          shippingJpy,
          profitJpy: usdCentsToJpy(netProfitUsdCents),
        };
      }

      return json(200, {
        days: range.days,
        from: range.from,
        to: range.to,
        /** The period asked for starts earlier than the charts do. */
        shortened: range.askedFrom !== null,
        kpi: {
          orderCount: { value: last24h.orderCount, deltaPct: pctChange(last24h.orderCount, prev24h.orderCount) },
          revenueJpy: { value: last24h.revenueJpy, deltaPct: pctChange(last24h.revenueJpy, prev24h.revenueJpy) },
          ebayRevenueJpy: { value: last24h.ebayRevenueJpy, deltaPct: pctChange(last24h.ebayRevenueJpy, prev24h.ebayRevenueJpy) },
          netProfitJpy: { value: last24h.netProfitJpy, deltaPct: pctChange(last24h.netProfitJpy, prev24h.netProfitJpy) },
          returnCount: { value: last24h.returnCount, deltaAbs: last24h.returnCount - prev24h.returnCount },
          profitMarginPct: {
            value: last24h.profitMarginBasisPoints !== null ? last24h.profitMarginBasisPoints / 100 : null,
            deltaPct:
              last24h.profitMarginBasisPoints !== null && prev24h.profitMarginBasisPoints !== null
                ? Math.round((last24h.profitMarginBasisPoints - prev24h.profitMarginBasisPoints) / 10) / 10
                : null,
          },
        },
        trend,
        channelBreakdown: { base: channelBreakdown("base"), ebay: channelBreakdown("ebay") },
        costMissingOrders: { last24h: last24hOrders.filter(isCostMissing).length, range: rangeOrders.filter(isCostMissing).length + costMissingBefore },
      });
    }

    // --- 分析 (Analytics) page ---
    // Two labels here deliberately don't match a literal reading of the design this page was
    // built from, because the literal metric isn't honestly computable from what this
    // platform actually stores:
    //  - "eBay転換率" (view-to-purchase conversion) would need eBay traffic/impression data --
    //    only eBay's Inventory/Offer/Order APIs are integrated (packages/adapters/ebay), never
    //    Trends/Marketing/Analytics. Replaced with "eBay出品成約率" (published-listing-to-sale
    //    rate), a real ratio this platform can compute.
    //  - "在庫回転ヒートマップ" (turnover-rate heatmap) would need a per-category *current
    //    inventory* denominator; product_master has no category column at all (confirmed via
    //    schema grep), so "per category" already means "per AI-drafted category proxy", and a
    //    full per-category inventory join across the whole catalog is out of scope here.
    //    Replaced with a weekly units-sold-by-category heatmap -- real counts, no invented rate.
    if (method === "GET" && path === "/admin/analytics/summary") {
      const days = Math.min(90, Math.max(7, Number(event.queryStringParameters?.days) || 30));
      const granularityRaw = event.queryStringParameters?.granularity;
      const granularity = granularityRaw === "weekly" || granularityRaw === "monthly" ? granularityRaw : "daily";
      const HEATMAP_WEEKS = 8;

      const now = new Date();
      const monthStart = startOfJstMonth(now);
      const prevMonthStart = startOfJstMonth(now, -1);
      const rangeStart = new Date(startOfJstDay(now).getTime() - (days - 1) * DAY_MS); // today is the last day
      const heatmapStart = new Date(startOfJstDay(now).getTime() - (HEATMAP_WEEKS * 7 - 1) * DAY_MS);
      const since = [rangeStart, prevMonthStart, heatmapStart].reduce((a, b) => (b < a ? b : a));
      const monthsForChannelChart = 4;
      const channelChartStart = startOfJstMonth(now, 1 - monthsForChannelChart);
      const ordersSince = channelChartStart < since ? channelChartStart : since;

      const usdPerJpy = await currentFxRate();

      const [placedOrders, draftsInRange, approvalLogs, ebayPublishedCount, inventoryTotalRows, baseConfidence, ebayConfidence, syncErrorsInRange] =
        await Promise.all([
          db.select().from(orders).where(and(eq(orders.tenantId, tenantId), gte(orders.placedAt, ordersSince))),
          db
            .select({ productId: aiListingDraft.productId, createdAt: aiListingDraft.createdAt, categoryCandidates: aiListingDraft.categoryCandidates })
            .from(aiListingDraft)
            .where(and(eq(aiListingDraft.tenantId, tenantId), gte(aiListingDraft.createdAt, since))),
          db
            .select({ entityId: auditLog.entityId, createdAt: auditLog.createdAt })
            .from(auditLog)
            .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "ebay_listing_publish_approved"), gte(auditLog.createdAt, since))),
          countChannelListingsByStatus(db, tenantId, "ebay", "published"),
          db
            .select({ total: sql<number>`coalesce(sum(${inventoryMaster.quantity}), 0)::int` })
            .from(inventoryMaster)
            .where(eq(inventoryMaster.tenantId, tenantId)),
          computeSyncConfidence(db, tenantId, "base", days * 24),
          computeSyncConfidence(db, tenantId, "ebay", days * 24),
          db
            .select({ errorCode: syncErrors.errorCode, createdAt: syncErrors.createdAt })
            .from(syncErrors)
            .where(and(eq(syncErrors.tenantId, tenantId), gte(syncErrors.createdAt, since))),
        ]);

      const relevantOrders = placedOrders.filter(countsAsSale);

      // Category proxy: an order's product's LATEST ai_listing_draft.category_candidates[0]
      // (regardless of when that draft was made -- unlike draftsInRange above, which is
      // window-scoped for the funnel/approval-rate stages, category assignment needs to reach
      // back arbitrarily far so an older, already-published product's past orders still get
      // classified). A product that never got an AI draft has no category signal at all.
      const orderProductIds = [...new Set(relevantOrders.map((o) => o.productId))];
      const productDraftsForCategory = orderProductIds.length
        ? await db
            .select({ productId: aiListingDraft.productId, categoryCandidates: aiListingDraft.categoryCandidates, createdAt: aiListingDraft.createdAt })
            .from(aiListingDraft)
            .where(and(eq(aiListingDraft.tenantId, tenantId), inArray(aiListingDraft.productId, orderProductIds)))
        : [];
      const categoryByProduct = new Map<string, string>();
      const latestDraftAtByProduct = new Map<string, Date>();
      for (const d of productDraftsForCategory) {
        const seen = latestDraftAtByProduct.get(d.productId);
        if (!seen || d.createdAt > seen) {
          latestDraftAtByProduct.set(d.productId, d.createdAt);
          categoryByProduct.set(d.productId, d.categoryCandidates[0]?.label ?? "未分類");
        }
      }
      function categoryFor(productId: string): string {
        return categoryByProduct.get(productId) ?? "未分類";
      }

      function orderProfit(o: (typeof relevantOrders)[number]) {
        const live = getLiveOrderProfit(o, usdPerJpy);
        return { revenueUsdCents: live.revenueUsdCents, netProfitUsdCents: o.profitFinalizedAt ? (o.finalizedNetProfitUsdCents ?? 0) : live.netProfitUsdCents };
      }
      function usdCentsToJpy(cents: number): number {
        return Math.round(cents / 100 / usdPerJpy);
      }
      function sumRevenueUsdCents(rows: typeof relevantOrders): number {
        return rows.reduce((s, o) => s + orderProfit(o).revenueUsdCents, 0);
      }
      function sumProfitUsdCents(rows: typeof relevantOrders): number {
        return rows.reduce((s, o) => s + orderProfit(o).netProfitUsdCents, 0);
      }

      // --- KPI row (calendar-month current vs. previous, same boundary as dashboard/summary) ---
      const currentMonthOrders = relevantOrders.filter((o) => o.placedAt >= monthStart);
      const previousMonthOrders = relevantOrders.filter((o) => o.placedAt >= prevMonthStart && o.placedAt < monthStart);

      const monthlyRevenueJpy = usdCentsToJpy(sumRevenueUsdCents(currentMonthOrders));
      const prevMonthlyRevenueJpy = usdCentsToJpy(sumRevenueUsdCents(previousMonthOrders));
      const monthlyProfitJpy = usdCentsToJpy(sumProfitUsdCents(currentMonthOrders));
      const prevMonthlyProfitJpy = usdCentsToJpy(sumProfitUsdCents(previousMonthOrders));

      const currentMonthEbayOrders = currentMonthOrders.filter((o) => o.channel === "ebay");
      const previousMonthEbayOrders = previousMonthOrders.filter((o) => o.channel === "ebay");
      // ebayPublishedCount is a CURRENT snapshot (no historical published-listing count is
      // kept), reused as the denominator for both months so the comparison isolates the
      // change in order volume rather than an unmeasurable change in listing count.
      const ebayListingConversionRate = ebayPublishedCount > 0 ? Math.round((currentMonthEbayOrders.length / ebayPublishedCount) * 1000) / 10 : null;
      const prevEbayListingConversionRate = ebayPublishedCount > 0 ? Math.round((previousMonthEbayOrders.length / ebayPublishedCount) * 1000) / 10 : null;

      const totalInventoryQty = inventoryTotalRows[0]?.total ?? 0;
      const currentMonthUnitsSold = currentMonthOrders.reduce((s, o) => s + o.quantity, 0);
      const previousMonthUnitsSold = previousMonthOrders.reduce((s, o) => s + o.quantity, 0);
      // Denominator is CURRENT total stock for both months (no historical inventory snapshot
      // exists in this schema) -- an approximation of turnover, not a fabricated figure.
      const turnoverRate = totalInventoryQty > 0 ? Math.round((currentMonthUnitsSold / totalInventoryQty) * 10) / 10 : null;
      const prevTurnoverRate = totalInventoryQty > 0 ? Math.round((previousMonthUnitsSold / totalInventoryQty) * 10) / 10 : null;

      // computeSyncConfidence has no "as of N days ago" parameter, only "trailing N hours from
      // now" -- so a real previous-period comparison isn't available without duplicating its
      // internal formula against an offset window. Left null rather than approximated.
      const syncSuccessRate = Math.round((baseConfidence.score + ebayConfidence.score) / 2);

      const currentMonthDraftProductIds = new Set(draftsInRange.filter((d) => d.createdAt >= monthStart).map((d) => d.productId));
      const previousMonthDraftProductIds = new Set(
        draftsInRange.filter((d) => d.createdAt >= prevMonthStart && d.createdAt < monthStart).map((d) => d.productId),
      );
      const currentMonthApprovedProductIds = new Set(approvalLogs.filter((a) => a.createdAt >= monthStart).map((a) => a.entityId));
      const previousMonthApprovedProductIds = new Set(
        approvalLogs.filter((a) => a.createdAt >= prevMonthStart && a.createdAt < monthStart).map((a) => a.entityId),
      );
      function approvalRate(draftIds: Set<string>, approvedIds: Set<string>): number | null {
        if (draftIds.size === 0) return null;
        let approved = 0;
        for (const id of draftIds) if (approvedIds.has(id)) approved++;
        return Math.round((approved / draftIds.size) * 1000) / 10;
      }
      const aiDraftApprovalRate = approvalRate(currentMonthDraftProductIds, currentMonthApprovedProductIds);
      const prevAiDraftApprovalRate = approvalRate(previousMonthDraftProductIds, previousMonthApprovedProductIds);

      // --- 売上推移 (granularity-bucketed trend) ---
      const rangeOrders = relevantOrders.filter((o) => o.placedAt >= rangeStart);
      function trendPoint(label: string, rows: typeof relevantOrders) {
        let base = 0;
        let ebay = 0;
        for (const o of rows) {
          const revenue = orderProfit(o).revenueUsdCents;
          if (o.channel === "ebay") ebay += revenue;
          else base += revenue;
        }
        return { period: label, totalRevenueJpy: usdCentsToJpy(base + ebay), baseRevenueJpy: usdCentsToJpy(base), ebayRevenueJpy: usdCentsToJpy(ebay) };
      }
      const trend: ReturnType<typeof trendPoint>[] = [];
      if (granularity === "monthly") {
        const months = Math.max(1, Math.ceil(days / 30));
        for (let i = months - 1; i >= 0; i--) {
          // Whole months, as in the chart beside it, also when the period starts within one.
          const bucketStart = startOfJstMonth(now, -i);
          const bucketEnd = startOfJstMonth(now, 1 - i);
          const [year, month] = jstDate(bucketStart).split("-");
          trend.push(trendPoint(`${year}/${Number(month)}`, relevantOrders.filter((o) => o.placedAt >= bucketStart && o.placedAt < bucketEnd)));
        }
      } else if (granularity === "weekly") {
        const weeks = Math.max(1, Math.ceil(days / 7));
        for (let i = 0; i < weeks; i++) {
          const bucketStart = new Date(rangeStart.getTime() + i * 7 * 24 * 60 * 60 * 1000);
          const bucketEnd = new Date(Math.min(bucketStart.getTime() + 7 * 24 * 60 * 60 * 1000, now.getTime()));
          trend.push(trendPoint(jstDate(bucketStart), rangeOrders.filter((o) => o.placedAt >= bucketStart && o.placedAt < bucketEnd)));
        }
      } else {
        for (let i = 0; i < days; i++) {
          const bucketStart = new Date(rangeStart.getTime() + i * 24 * 60 * 60 * 1000);
          const bucketEnd = new Date(bucketStart.getTime() + 24 * 60 * 60 * 1000);
          trend.push(trendPoint(jstDate(bucketStart), rangeOrders.filter((o) => o.placedAt >= bucketStart && o.placedAt < bucketEnd)));
        }
      }

      // --- チャネル別売上 (fixed monthly, independent of the granularity toggle above) ---
      const channelByMonth: Array<{ month: string; baseRevenueJpy: number; ebayRevenueJpy: number }> = [];
      for (let i = monthsForChannelChart - 1; i >= 0; i--) {
        const bucketStart = startOfJstMonth(now, -i);
        const bucketEnd = startOfJstMonth(now, 1 - i);
        const monthOrders = relevantOrders.filter((o) => o.placedAt >= bucketStart && o.placedAt < bucketEnd);
        let base = 0;
        let ebay = 0;
        for (const o of monthOrders) {
          const revenue = orderProfit(o).revenueUsdCents;
          if (o.channel === "ebay") ebay += revenue;
          else base += revenue;
        }
        channelByMonth.push({ month: `${Number(jstDate(bucketStart).slice(5, 7))}月`, baseRevenueJpy: usdCentsToJpy(base), ebayRevenueJpy: usdCentsToJpy(ebay) });
      }

      // --- 利益構成ウォーターフォール (combined across channels, over the selected range) ---
      let waterfallRevenueUsdCents = 0;
      let waterfallProfitUsdCents = 0;
      let waterfallCostJpy = 0;
      let waterfallFeesUsdCents = 0;
      let waterfallShippingJpy = 0;
      for (const o of rangeOrders) {
        if (isPriceMissing(o)) continue;
        const p = orderProfit(o);
        waterfallRevenueUsdCents += p.revenueUsdCents;
        waterfallProfitUsdCents += p.netProfitUsdCents;
        waterfallCostJpy += (o.costJpy ?? 0) * o.quantity;
        waterfallFeesUsdCents += (o.ebayFeeUsdCents ?? 0) + (o.paymentFeeUsdCents ?? 0);
        waterfallShippingJpy += o.shippingCostJpy ?? 0;
      }
      // 利益 also reflects ad spend/FX cost/return amount (computeOrderProfit's other cost
      // lines), not broken out as their own waterfall step here -- same documented gap as
      // orders/summary's channelBreakdown.
      const profitWaterfall = {
        revenueJpy: usdCentsToJpy(waterfallRevenueUsdCents),
        costJpy: waterfallCostJpy,
        feesJpy: usdCentsToJpy(waterfallFeesUsdCents),
        shippingJpy: waterfallShippingJpy,
        profitJpy: usdCentsToJpy(waterfallProfitUsdCents),
      };

      // --- カテゴリ別売上 ---
      const categoryRevenueUsdCents = new Map<string, number>();
      for (const o of rangeOrders) {
        const cat = categoryFor(o.productId);
        categoryRevenueUsdCents.set(cat, (categoryRevenueUsdCents.get(cat) ?? 0) + orderProfit(o).revenueUsdCents);
      }
      const categoryRevenue = [...categoryRevenueUsdCents.entries()]
        .map(([category, usdCents]) => ({ category, revenueJpy: usdCentsToJpy(usdCents) }))
        .sort((a, b) => b.revenueJpy - a.revenueJpy)
        .slice(0, 7);

      // --- カテゴリ別 週次販売数ヒートマップ (see this route's own header comment) ---
      const heatmapCategories = categoryRevenue.slice(0, 5).map((c) => c.category);
      const heatmapOrders = relevantOrders.filter((o) => o.placedAt >= heatmapStart);
      const weeks: string[] = [];
      const heatmapCells: number[][] = heatmapCategories.map(() => []);
      for (let w = 0; w < HEATMAP_WEEKS; w++) {
        const weekStart = new Date(heatmapStart.getTime() + w * 7 * 24 * 60 * 60 * 1000);
        const weekEnd = new Date(weekStart.getTime() + 7 * 24 * 60 * 60 * 1000);
        weeks.push(jstDate(weekStart).slice(5));
        const weekOrders = heatmapOrders.filter((o) => o.placedAt >= weekStart && o.placedAt < weekEnd);
        heatmapCategories.forEach((cat, ci) => {
          const units = weekOrders.filter((o) => categoryFor(o.productId) === cat).reduce((s, o) => s + o.quantity, 0);
          heatmapCells[ci]!.push(units);
        });
      }

      // --- AI出品 -> 公開 -> 受注 ファネル (scoped to the same selected range) ---
      const funnelGeneratedProductIds = new Set(draftsInRange.filter((d) => d.createdAt >= rangeStart).map((d) => d.productId));
      const funnelPublishedRows =
        funnelGeneratedProductIds.size > 0
          ? await db
              .select({ productId: channelListings.productId })
              .from(channelListings)
              .where(
                and(
                  eq(channelListings.tenantId, tenantId),
                  eq(channelListings.channel, "ebay"),
                  eq(channelListings.status, "published"),
                  inArray(channelListings.productId, [...funnelGeneratedProductIds]),
                ),
              )
          : [];
      const funnelPublishedProductIds = new Set(funnelPublishedRows.map((r) => r.productId));
      const funnelOrderedProductIds = new Set(rangeOrders.filter((o) => funnelPublishedProductIds.has(o.productId)).map((o) => o.productId));
      const funnel = { generated: funnelGeneratedProductIds.size, published: funnelPublishedProductIds.size, ordered: funnelOrderedProductIds.size };

      // --- 運用インサイト (rule-based, gated by a minimum real gap so routine noise never
      // shows up as a headline -- same spirit as GET /admin/orders's belowAverageMargin guard) ---
      const insights: Array<{ tone: "info" | "warn" | "ok"; message: string }> = [];
      const currentEbayShare = monthlyRevenueJpy > 0 ? (usdCentsToJpy(sumRevenueUsdCents(currentMonthEbayOrders)) / monthlyRevenueJpy) * 100 : null;
      const previousEbayShare =
        prevMonthlyRevenueJpy > 0 ? (usdCentsToJpy(sumRevenueUsdCents(previousMonthEbayOrders)) / prevMonthlyRevenueJpy) * 100 : null;
      if (currentEbayShare !== null && previousEbayShare !== null && Math.abs(currentEbayShare - previousEbayShare) >= 3) {
        const up = currentEbayShare > previousEbayShare;
        insights.push({
          tone: up ? "info" : "warn",
          message: `売上のうち eBay の割合が${up ? "増え" : "減り"}ました。先月は${previousEbayShare.toFixed(0)}%、今月は${currentEbayShare.toFixed(0)}%です。`,
        });
      }

      const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
      const diffErrorCodes = new Set(["inventory_drift", "possible_double_sale"]);
      const thisWeekDiffCount = syncErrorsInRange.filter((e) => e.createdAt >= weekAgo && diffErrorCodes.has(e.errorCode)).length;
      const lastWeekDiffCount = syncErrorsInRange.filter((e) => e.createdAt >= twoWeeksAgo && e.createdAt < weekAgo && diffErrorCodes.has(e.errorCode)).length;
      const diffDeltaPct = pctChange(thisWeekDiffCount, lastWeekDiffCount);
      if (diffDeltaPct !== null && Math.abs(diffDeltaPct) >= 20) {
        insights.push({
          tone: diffDeltaPct < 0 ? "ok" : "warn",
          message: `在庫の数のずれが${diffDeltaPct < 0 ? "減り" : "増え"}ました。先週は${lastWeekDiffCount}件、この7日間は${thisWeekDiffCount}件です。`,
        });
      }

      if (aiDraftApprovalRate !== null && prevAiDraftApprovalRate !== null && Math.abs(aiDraftApprovalRate - prevAiDraftApprovalRate) >= 3) {
        const up = aiDraftApprovalRate > prevAiDraftApprovalRate;
        insights.push({
          tone: up ? "info" : "warn",
          message: `承認した出品文の割合が${up ? "増え" : "減り"}ました。先月は${prevAiDraftApprovalRate}%、今月は${aiDraftApprovalRate}%です。`,
        });
      }

      const thisWeekErrorCount = syncErrorsInRange.filter((e) => e.createdAt >= weekAgo).length;
      const lastWeekErrorCount = syncErrorsInRange.filter((e) => e.createdAt >= twoWeeksAgo && e.createdAt < weekAgo).length;
      const errorDeltaPct = pctChange(thisWeekErrorCount, lastWeekErrorCount);
      if (errorDeltaPct !== null && Math.abs(errorDeltaPct) >= 20) {
        insights.push({
          tone: errorDeltaPct < 0 ? "ok" : "warn",
          message: `BASE や eBay との連携でうまくいかなかった回数が${errorDeltaPct < 0 ? "減り" : "増え"}ました。先週は${lastWeekErrorCount}件、この7日間は${thisWeekErrorCount}件です。`,
        });
      }

      return json(200, {
        days,
        granularity,
        kpi: {
          monthlyRevenueJpy: { value: monthlyRevenueJpy, deltaPct: pctChange(monthlyRevenueJpy, prevMonthlyRevenueJpy) },
          monthlyProfitJpy: { value: monthlyProfitJpy, deltaPct: pctChange(monthlyProfitJpy, prevMonthlyProfitJpy) },
          ebayListingConversionRate: {
            value: ebayListingConversionRate,
            deltaPct:
              ebayListingConversionRate !== null && prevEbayListingConversionRate !== null
                ? Math.round((ebayListingConversionRate - prevEbayListingConversionRate) * 10) / 10
                : null,
          },
          turnoverRate: {
            value: turnoverRate,
            deltaPct: turnoverRate !== null && prevTurnoverRate !== null ? Math.round((turnoverRate - prevTurnoverRate) * 10) / 10 : null,
          },
          syncSuccessRate: { value: syncSuccessRate, deltaPct: null },
          aiDraftApprovalRate: {
            value: aiDraftApprovalRate,
            deltaPct: aiDraftApprovalRate !== null && prevAiDraftApprovalRate !== null ? Math.round((aiDraftApprovalRate - prevAiDraftApprovalRate) * 10) / 10 : null,
          },
        },
        trend,
        channelByMonth,
        profitWaterfall,
        costMissingOrders: { month: currentMonthOrders.filter(isCostMissing).length, range: rangeOrders.filter(isCostMissing).length },
        feesMissingOrders: rangeOrders.filter((o) => o.ebayFeeUsdCents == null && o.paymentFeeUsdCents == null).length,
        categoryRevenue,
        turnoverHeatmap: { weeks, categories: heatmapCategories, cells: heatmapCells },
        funnel,
        insights,
      });
    }

    // 商品別ランキング table on the 分析 page.
    if (method === "GET" && path === "/admin/analytics/products") {
      const days = Math.min(90, Math.max(7, Number(event.queryStringParameters?.days) || 30));
      const sortRaw = event.queryStringParameters?.sort;
      const sort = (["revenue", "profit", "orders", "turnover"] as const).find((s) => s === sortRaw) ?? "revenue";
      const limit = Math.min(50, Math.max(1, Number(event.queryStringParameters?.limit) || 10));

      const rangeStart = new Date(startOfJstDay(new Date()).getTime() - (days - 1) * DAY_MS); // as in the summary above
      const usdPerJpy = await currentFxRate();

      const placedOrders = await db.select().from(orders).where(and(eq(orders.tenantId, tenantId), gte(orders.placedAt, rangeStart)));

      const byProduct = new Map<string, { revenueUsdCents: number; netProfitUsdCents: number; orderCount: number; unitsSold: number; costMissingOrders: number }>();
      for (const o of placedOrders.filter(countsAsSale)) {
        const live = getLiveOrderProfit(o, usdPerJpy);
        const netProfitUsdCents = o.profitFinalizedAt ? (o.finalizedNetProfitUsdCents ?? 0) : live.netProfitUsdCents;
        const entry = byProduct.get(o.productId) ?? { revenueUsdCents: 0, netProfitUsdCents: 0, orderCount: 0, unitsSold: 0, costMissingOrders: 0 };
        entry.revenueUsdCents += live.revenueUsdCents;
        entry.netProfitUsdCents += netProfitUsdCents;
        entry.orderCount += 1;
        entry.unitsSold += o.quantity;
        if (isCostMissing(o)) entry.costMissingOrders += 1;
        byProduct.set(o.productId, entry);
      }

      const productIds = [...byProduct.keys()];
      const [productRows, inventoryRows] = await Promise.all([
        productIds.length
          ? db
              .select({ id: productMaster.id, sku: productMaster.sku, title: productMaster.title, images: productMaster.images })
              .from(productMaster)
              .where(and(eq(productMaster.tenantId, tenantId), inArray(productMaster.id, productIds)))
          : [],
        productIds.length
          ? db
              .select({ productId: inventoryMaster.productId, quantity: inventoryMaster.quantity })
              .from(inventoryMaster)
              .where(and(eq(inventoryMaster.tenantId, tenantId), inArray(inventoryMaster.productId, productIds)))
          : [],
      ]);
      const productById = new Map(productRows.map((p) => [p.id, p]));
      const quantityByProduct = new Map(inventoryRows.map((r) => [r.productId, r.quantity]));

      function usdCentsToJpy(cents: number): number {
        return Math.round(cents / 100 / usdPerJpy);
      }

      const ranked = productIds.map((id) => {
        const stats = byProduct.get(id)!;
        const qty = quantityByProduct.get(id) ?? 0;
        // Same current-stock-as-denominator approximation as the summary route's turnoverRate.
        const turnoverRate = qty > 0 ? Math.round((stats.unitsSold / qty) * 10) / 10 : null;
        return {
          productId: id,
          title: productById.get(id)?.title ?? null,
          sku: productById.get(id)?.sku ?? null,
          images: productById.get(id)?.images ?? [],
          revenueJpy: usdCentsToJpy(stats.revenueUsdCents),
          profitJpy: usdCentsToJpy(stats.netProfitUsdCents),
          orderCount: stats.orderCount,
          costMissingOrders: stats.costMissingOrders,
          turnoverRate,
        };
      });

      const SORT_KEY: Record<typeof sort, (r: (typeof ranked)[number]) => number> = {
        revenue: (r) => r.revenueJpy,
        profit: (r) => r.profitJpy,
        orders: (r) => r.orderCount,
        turnover: (r) => r.turnoverRate ?? -Infinity,
      };
      ranked.sort((a, b) => SORT_KEY[sort](b) - SORT_KEY[sort](a));

      return json(200, { products: ranked.slice(0, limit), sort, days });
    }

    if (method === "GET" && /^\/admin\/products\/[^/]+\/orders$/.test(path)) {
      const id = path.split("/")[3]!;
      const orderRows = await listOrdersForProduct(db, tenantId, id);
      return json(200, { orders: orderRows });
    }

    if (method === "GET" && /^\/admin\/orders\/[^/]+\/profit$/.test(path)) {
      const id = path.split("/")[3]!;
      const [order] = await db
        .select()
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, id)))
        .limit(1);
      if (!order) return json(404, { error: "order_not_found" });

      if (order.profitFinalizedAt) {
        return json(200, {
          finalized: true,
          netProfitUsdCents: order.finalizedNetProfitUsdCents,
          profitFinalizedAt: order.profitFinalizedAt,
        });
      }
      const usdPerJpy = await currentFxRate();
      return json(200, { finalized: false, ...getLiveOrderProfit(order, usdPerJpy) });
    }

    // The tracking number of a shipped eBay order, added later or corrected after eBay refused it.
    if (method === "POST" && /^\/admin\/orders\/[^/]+\/tracking$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as { trackingNumber?: unknown; shippingCarrierCode?: unknown };
      const trackingNumber = typeof body.trackingNumber === "string" ? body.trackingNumber.trim().slice(0, 100) : "";
      const carrier = typeof body.shippingCarrierCode === "string" ? body.shippingCarrierCode.trim().slice(0, 100) : "";
      if (!toEbayTrackingNumber(trackingNumber) || !carrier) return json(400, { error: "invalid_tracking", message: "追跡番号と運送会社の両方を入れてください。" });
      const order = await setEbayOrderTracking(db, tenantId, id, { trackingNumber, shippingCarrierCode: toEbayCarrierCode(carrier) });
      if (!order) return json(409, { error: "tracking_not_editable", message: "発送済みで、まだ eBay に送っていない注文だけ変えられます。" });
      await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "order_tracking_changed", entityType: "order", entityId: id, after: { trackingNumber, shippingCarrierCode: order.shippingCarrierCode } });
      return json(200, { ebayTrackingSyncStatus: await pushTrackingToEbay(db, tenantId, order) });
    }

    if (method === "POST" && /^\/admin\/orders\/[^/]+\/status$/.test(path)) {
      // Every order status change is human-triggered here -- never automatic (matches this
      // platform's existing rule that AI never changes price/listing state without approval).
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as {
        status?: string;
        extra?: Record<string, number>;
        trackingNumber?: string;
        shippingCarrierCode?: string;
        ddpConfirmed?: boolean;
        /** Another product of the same parcel: the buyer was just told about it. */
        buyerAlreadyTold?: boolean;
      };
      const parsedStatus = OrderStatus.safeParse(body.status);
      if (!parsedStatus.success) return json(400, { error: "invalid_status", validValues: OrderStatus.options });

      // body.extra is only ever meant to carry the specific financial fields documented on
      // TransitionOrderStatusOptions.extra -- picked explicitly here (rather than spread)
      // so a client can never smuggle an unrelated column (e.g. "status") into the DB update
      // through this loosely-typed JSON field and bypass the validated state machine below.
      // PROFIT_AFFECTING_EXTRA_KEYS is shared with transitionOrderStatus's own finalized-profit
      // invalidation check, so this whitelist and "what counts as profit-affecting" can't drift.
      const extraNumeric: Record<string, number> = {};
      for (const key of PROFIT_AFFECTING_EXTRA_KEYS) {
        const value = body.extra?.[key];
        if (typeof value === "number") extraNumeric[key] = value;
      }

      try {
        // transitionOrderStatus itself gates a DDP-required SHIPPED transition on
        // body.ddpConfirmed (throwing DdpConfirmationRequiredError otherwise) -- see its own
        // doc comment and assessDdpRequirement (@ai-ec/core) for why: eBay requires DDP
        // (Delivered Duty Paid) customs clearance for US-bound Japan/Korea shipments under
        // $2,500 (effective 2025-10-17), and this platform can't verify the shipping method
        // itself, so a human must affirmatively confirm it was used.
        const updated = await transitionOrderStatus(db, tenantId, id, parsedStatus.data, {
          extra: {
            ...extraNumeric,
            ...(body.trackingNumber ? { trackingNumber: body.trackingNumber } : {}),
            ...(body.shippingCarrierCode ? { shippingCarrierCode: body.shippingCarrierCode } : {}),
          },
          ddpConfirmed: body.ddpConfirmed === true,
        });
        await recordAuditLog(db, {
          tenantId,
          actor: actorFromEvent(event),
          action: "order_status_changed",
          entityType: "order",
          entityId: id,
          after: { status: parsedStatus.data },
        });

        // Best-effort: never blocks the status change itself. See order-tracking.ts.
        const ebayTrackingSyncStatus = parsedStatus.data === "SHIPPED" ? await pushTrackingToEbay(db, tenantId, updated) : "skipped";

        // BASE has no webhook/notification feature of its own (confirmed against BASE's own
        // help center), and this platform never writes order status back to BASE -- so unlike
        // an eBay order (which eBay itself notifies the buyer for, once tracking is uploaded
        // above), a BASE buyer would otherwise never hear that their order shipped at all.
        // Best-effort, same reasoning as the eBay push: never blocks the status transition.
        let shippingNoticeEmailStatus: "sent" | "skipped" | "failed" = "skipped";
        if (parsedStatus.data === "SHIPPED" && updated.channel === "base" && updated.buyerEmail && body.buyerAlreadyTold !== true) {
          try {
            const [tenant] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
            const tenantName = tenant?.name ?? "ショップ";
            const greeting = updated.buyerName ? `${updated.buyerName} 様` : "お客様";
            const trackingLine =
              updated.trackingNumber && updated.shippingCarrierCode
                ? `\n■追跡番号: ${updated.trackingNumber}(${updated.shippingCarrierCode})\n`
                : "\n";
            await sendEmail({
              to: updated.buyerEmail,
              subject: `【${tenantName}】ご注文の商品を発送いたしました`,
              bodyText: `${greeting}\n\nいつもご利用ありがとうございます。\nご注文いただいた商品を発送いたしました。\n\n■ご注文番号: ${updated.externalOrderId}${trackingLine}\n今後ともよろしくお願いいたします。\n\n${tenantName}`,
            });
            shippingNoticeEmailStatus = "sent";
          } catch (err) {
            shippingNoticeEmailStatus = "failed";
            await recordSyncError(db, {
              tenantId,
              channel: "base",
              productId: updated.productId,
              errorCode: "shipping_notice_email_failed",
              errorMessage: (err as Error).message,
            });
          }
        }

        return json(200, { order: updated, ebayTrackingSyncStatus, shippingNoticeEmailStatus });
      } catch (err) {
        if (err instanceof InvalidOrderTransitionError) {
          return json(409, { error: "invalid_transition", message: err.message });
        }
        if (err instanceof DdpConfirmationRequiredError) {
          return json(400, { error: "ddp_confirmation_required", message: err.reasonJa });
        }
        if (err instanceof OrderStatusConflictError) {
          return json(409, { error: "status_conflict", message: err.message });
        }
        throw err;
      }
    }

    if (method === "POST" && /^\/admin\/orders\/[^/]+\/finalize-profit$/.test(path)) {
      // 利益確定 lifecycle stage. Safe to call more than once (see finalizeOrderProfit) --
      // e.g. an admin corrects a fee via the status/extra field, then re-finalizes.
      const id = path.split("/")[3]!;
      const usdPerJpy = await currentFxRate();
      let updated: Awaited<ReturnType<typeof finalizeOrderProfit>>;
      try {
        updated = await finalizeOrderProfit(db, tenantId, id, usdPerJpy);
      } catch (err) {
        if (err instanceof OrderPriceUnknownError) return json(409, { error: "sale_price_unknown", message: "売れた金額が分からない注文なので、利益を確定できません。" });
        throw err;
      }

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "order_profit_finalized",
        entityType: "order",
        entityId: id,
        after: { netProfitUsdCents: updated.finalizedNetProfitUsdCents },
      });
      return json(200, { order: updated });
    }

    // The purchase cost of an order sold before it was entered: the product's own cost is only
    // copied to an order when it sells (decision 165).
    if (method === "POST" && /^\/admin\/orders\/[^/]+\/cost$/.test(path)) {
      const id = path.split("/")[3]!;
      const costJpy = amountOrNull((JSON.parse(event.body ?? "{}") as { costJpy?: unknown }).costJpy);
      if (costJpy === undefined) return json(400, INVALID_AMOUNT);
      const { before, order } = await setOrderCost(db, tenantId, id, costJpy);
      if (before !== costJpy) {
        await recordAuditLog(db, { tenantId, actor: actorFromEvent(event), action: "order_cost_changed", entityType: "order", entityId: id, before: { costJpy: before }, after: { costJpy } });
      }
      return json(200, { orderId: order.id, costJpy: order.costJpy });
    }

    // --- Commercial-features round: 仕入 (purchase cost entry, item #3/#4) ---

    if (method === "POST" && /^\/admin\/products\/[^/]+\/purchase-info$/.test(path)) {
      const id = path.split("/")[3]!;
      const body = JSON.parse(event.body ?? "{}") as { costJpy?: number | null; purchasedAt?: string };
      // null takes the cost out again: unknown is not 0 yen, which would show a profit too high.
      const costJpy = amountOrNull(body.costJpy);
      if (costJpy === undefined) return json(400, INVALID_AMOUNT);
      const purchasedAt = costJpy === null ? null : body.purchasedAt ? new Date(body.purchasedAt) : new Date();
      if (purchasedAt && Number.isNaN(purchasedAt.getTime())) return json(400, { error: "invalid_date" });
      const [updated] = await db
        .update(productMaster)
        .set({ costJpy, purchasedAt, updatedAt: new Date() })
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .returning({ id: productMaster.id });
      if (!updated) return json(404, { error: "product_not_found" });

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "product_purchased",
        entityType: "product",
        entityId: id,
        after: { costJpy, purchasedAt },
      });
      return json(200, { productId: id, costJpy, purchasedAt });
    }

    // --- Commercial-features round: 在庫を分離 (item #2) ---

    if (method === "GET" && /^\/admin\/products\/[^/]+\/inventory-breakdown$/.test(path)) {
      const id = path.split("/")[3]!;
      const breakdown = await getInventoryBreakdown(db, tenantId, id);
      if (!breakdown) return json(404, { error: "not_found" });
      return json(200, breakdown);
    }

    // --- Commercial-features round: 滞留商品管理 (item #5) ---

    if (method === "GET" && path === "/admin/stale-products") {
      const minDays = event.queryStringParameters?.minDays ? Number(event.queryStringParameters.minDays) : undefined;
      const staleProducts = await findStaleProducts(db, tenantId, minDays);
      return json(200, { staleProducts });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/stale-suggestion$/.test(path)) {
      // Live-generated, never persisted or auto-applied -- any resulting price change or
      // re-listing still goes through the existing human-approval publish/update gates.
      const id = path.split("/")[3]!;
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });

      if ((await getServiceState(db)).serviceMode === "protect") return json(503, AI_PAUSED_BODY);
      // Same all-or-nothing admission as ai-generate-worker (monthly count, JST-day count,
      // worst-case cost against the plan's AI budget), settled to the measured cost on
      // success and released on failure, so a failed attempt never consumes quota.
      const staleBilling = await getTenantBillingStatus(db, tenantId);
      const staleAdmission = await admitAiProcessing(db, tenantId, staleBilling?.plan ?? "standard", process.env);
      if (!staleAdmission.ok) {
        return json(429, { error: "ai_quota_exceeded", reason: staleAdmission.reason, message: aiRefusalMessage(staleAdmission.reason) });
      }

      const daysListed = daysWithoutSale(product.createdAt, (await lastSaleDates(db, tenantId, [id])).get(id) ?? null, new Date());
      let suggestion;
      try {
        const staleMetered = meterModelClient(createPlatformAiClient(db, process.env, staleBilling?.plan ?? "standard", "text"));
        suggestion = await suggestStaleProductImprovement(
          staleMetered.client,
          {
            titleJa: product.title,
            descriptionJa: product.descriptionJa,
            brand: product.brand,
            material: product.material,
            sizeLabel: product.sizeLabel,
            priceJpy: product.priceJpy,
            imageCount: product.images.length,
          },
          daysListed,
        );
        await settleAiCalls(db, staleAdmission.reservation, staleMetered.calls, process.env);
      } catch (err) {
        await releaseAiProcessing(db, staleAdmission.reservation);
        if (err instanceof AiCapacityError) return aiCapacityResponse(err);
        throw err;
      }
      return json(200, { productId: id, daysListed, ...suggestion });
    }

    // --- Commercial-features round: SNS管理 (item #6) ---

    if (method === "GET" && /^\/admin\/products\/[^/]+\/sns$/.test(path)) {
      const id = path.split("/")[3]!;
      const content = await getSnsContent(db, tenantId, id);
      return json(200, { snsContent: content });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/sns\/script$/.test(path)) {
      const id = path.split("/")[3]!;
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!product) return json(404, { error: "product_not_found" });

      // Same admission as the stale-suggestion route above.
      if ((await getServiceState(db)).serviceMode === "protect") return json(503, AI_PAUSED_BODY);
      const snsBilling = await getTenantBillingStatus(db, tenantId);
      const snsAdmission = await admitAiProcessing(db, tenantId, snsBilling?.plan ?? "standard", process.env);
      if (!snsAdmission.ok) {
        return json(429, { error: "ai_quota_exceeded", reason: snsAdmission.reason, message: aiRefusalMessage(snsAdmission.reason) });
      }

      let saved;
      let script;
      try {
        const snsMetered = meterModelClient(createPlatformAiClient(db, process.env, snsBilling?.plan ?? "standard", "text"));
        script = await generateSnsScript(snsMetered.client, {
          titleJa: product.title,
          descriptionJa: product.descriptionJa,
          brand: product.brand,
          material: product.material,
          sizeLabel: product.sizeLabel,
          priceJpy: product.priceJpy,
          imageCount: product.images.length,
        });
        const promptVersion = "sns-script-v1";
        saved = await upsertSnsScript(db, tenantId, id, script.scriptText, promptVersion);
        await settleAiCalls(db, snsAdmission.reservation, snsMetered.calls, process.env);
      } catch (err) {
        await releaseAiProcessing(db, snsAdmission.reservation);
        if (err instanceof AiCapacityError) return aiCapacityResponse(err);
        throw err;
      }

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "sns_script_generated",
        entityType: "product",
        entityId: id,
      });
      return json(200, { snsContent: saved, needsHumanReview: script.needsHumanReview, reviewNotes: script.reviewNotes });
    }

    if (method === "POST" && /^\/admin\/products\/[^/]+\/sns\/status$/.test(path)) {
      const id = path.split("/")[3]!;
      // sns_content.productId is this table's own primary key (not a (tenantId, productId)
      // composite), and markSnsStatus's upsert never checks or sets tenantId on conflict --
      // without this ownership check first, a tenant could flip another tenant's SNS status
      // flags (or, if no row exists yet for that product, silently create one misattributed
      // to itself) purely by guessing/learning another tenant's productId. Mirrors the same
      // check POST /admin/products/{id}/sns/script already does above.
      const [snsProduct] = await db
        .select({ id: productMaster.id })
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, id)))
        .limit(1);
      if (!snsProduct) return json(404, { error: "product_not_found" });

      const body = JSON.parse(event.body ?? "{}") as {
        videoCreated?: boolean;
        instagramPosted?: boolean;
        tiktokPosted?: boolean;
      };
      const updated = await markSnsStatus(db, tenantId, id, body);

      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "sns_status_updated",
        entityType: "product",
        entityId: id,
        after: body,
      });
      return json(200, { snsContent: updated });
    }

    // --- Commercial-features round: 同期状態State Machine (item #8) ---

    if (method === "GET" && path === "/admin/sync/state") {
      const channel = event.queryStringParameters?.channel;
      if (!channel) return json(400, { error: "channel_required" });
      const state = await computeChannelSyncState(db, tenantId, channel);
      return json(200, state);
    }

    // Onboarding screen (apps/admin/app/onboarding): a simple, reliable "is this channel
    // connected yet" boolean -- computeChannelSyncState's HEALTHY/DEGRADED/... states are
    // about ongoing sync health, not "has this tenant ever connected an account", and are
    // not a safe stand-in for a brand-new tenant that hasn't connected anything at all.
    if (method === "GET" && path === "/admin/oauth/status") {
      const [baseAccountId] = await listConnectedAccountIds(db, tenantId, "base");
      const [ebayAccountId] = await listConnectedAccountIds(db, tenantId, "ebay");
      // Whether the onboarding wizard's own "eBayの事業者ポリシーを設定する" step has
      // already been completed -- read from where POST /admin/ebay/policies persists it,
      // so a page reload can tell this step is already done instead of resetting to
      // "not configured" (previously a client-only flag lost on every remount).
      const [tenantRow] = await db
        .select({ ebayFulfillmentPolicyId: tenants.ebayFulfillmentPolicyId, ebayLocationKey: tenants.ebayLocationKey })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      return json(200, {
        base: Boolean(baseAccountId),
        ebay: Boolean(ebayAccountId),
        ebayPoliciesConfigured: Boolean(tenantRow?.ebayFulfillmentPolicyId),
        ebayLocationConfigured: Boolean(tenantRow?.ebayLocationKey),
        // The operator's eBay keys are the Sandbox ones: nothing listed here reaches real buyers.
        // Only the flag is read, never a key; no eBay keys at all reads as false.
        ebaySandbox: await ebayIsSandbox(),
      });
    }

    // --- New in the multi-tenant retrofit: mint the signed OAuth authorize URL server-side
    // from this caller's own tenantId, rather than trusting a client-supplied tenant hint on
    // the public /oauth/.../authorize routes (see services/lambdas/oauth-{base,ebay}). ---

    if (method === "GET" && /^\/admin\/oauth\/[^/]+\/authorize-url$/.test(path)) {
      const channelParsed = ChannelType.safeParse(path.split("/")[3]);
      if (!channelParsed.success || !IMPLEMENTED_CHANNELS.includes(channelParsed.data)) return json(400, { error: "unknown_channel" });
      const channel = channelParsed.data;
      // The operator has not registered this platform's app with the channel yet (no
      // *_APP_CREDENTIALS / redirect URI in the environment): say so plainly instead of a
      // bare 500, so the UI can tell the merchant this channel is not available yet.
      if (missingChannelConfig(channel).length > 0) return json(503, { error: "channel_not_configured", channel });
      if (channel === "ebay") {
        const creds = await getAppCredentials<EbayAppCredentials>("ebay");
        const adapter = createEbayAdapter(creds);
        const state = signState(creds.clientSecret, tenantId);
        const url = adapter.getAuthorizationUrl(state, creds.ruName);
        return json(200, { url });
      }
      if (channel === "shopify") {
        // Unlike BASE/eBay, Shopify's own authorize URL is store-specific
        // (https://{shop}.myshopify.com/admin/oauth/authorize) -- the tenant must tell us
        // which store before we can build it. Validated the same way oauth-shopify's own
        // callback validates its `shop` query param (SSRF-sensitive: used verbatim to build
        // a URL this platform's servers then fetch).
        const shop = event.queryStringParameters?.shop;
        if (!shop) return json(400, { error: "missing_shop" });
        let shopDomain: string;
        try {
          shopDomain = normalizeShopDomain(shop);
        } catch {
          return json(400, { error: "invalid_shop" });
        }
        const creds = await getAppCredentials<ShopifyAppCredentials>("shopify");
        const adapter = createShopifyAdapter(creds, shopDomain);
        const state = signState(creds.clientSecret, tenantId);
        const url = adapter.getAuthorizationUrl(state, requireEnv("SHOPIFY_OAUTH_REDIRECT_URI"));
        return json(200, { url });
      }
      const creds = await getAppCredentials<{ clientId: string; clientSecret: string }>("base");
      const adapter = new BaseAdapter(creds);
      const state = signState(creds.clientSecret, tenantId);
      const url = adapter.getAuthorizationUrl(state, requireEnv("BASE_OAUTH_REDIRECT_URI"));
      return json(200, { url });
    }

    // --- Commercial-features round: SLO/監視 (item #9) ---

    if (method === "GET" && path === "/admin/slo") {
      const asked = Number(event.queryStringParameters?.windowHours);
      const windowHours = asked >= 1 && asked <= 24 * 30 ? asked : 24;
      const [base, ebay, shop] = await Promise.all([
        computeSyncConfidence(db, tenantId, "base", windowHours),
        computeSyncConfidence(db, tenantId, "ebay", windowHours),
        getShopHealth(db, tenantId, new Date(Date.now() - windowHours * 60 * 60 * 1000)),
      ]);
      return json(200, { windowHours, syncSuccessRate: { base, ebay }, ...shop });
    }

    // --- チャネル同期 round: 接続詳細・同期ジョブキュー・パイプライン ---
    // Deliberately a NEW route rather than extending GET /admin/oauth/status -- that route's
    // { base: boolean, ebay: boolean, ebayPoliciesConfigured } shape is already relied on by
    // /onboarding and /commerce, and this page needs a much richer per-channel payload
    // (token expiry, last-synced time, derived sync state) that would be a breaking shape
    // change for those existing callers.

    if (method === "GET" && path === "/admin/sync/connections") {
      async function connectionDetail(channel: ChannelType) {
        const [connection] = await db
          .select()
          .from(oauthConnections)
          .where(and(eq(oauthConnections.tenantId, tenantId), eq(oauthConnections.channel, channel)))
          .orderBy(desc(oauthConnections.updatedAt))
          .limit(1);
        const [lastSyncedAt, syncState] = await Promise.all([
          getLatestSyncedAt(db, tenantId, channel),
          computeChannelSyncState(db, tenantId, channel),
        ]);
        return {
          connected: Boolean(connection),
          externalAccountId: connection?.externalAccountId ?? null,
          expiresAt: connection?.expiresAt?.toISOString() ?? null,
          lastSyncedAt: lastSyncedAt?.toISOString() ?? null,
          state: syncState.state,
          reasons: syncState.reasons,
        };
      }
      // Built from IMPLEMENTED_CHANNELS (today: exactly base/ebay, same wire shape as before
      // this loop) rather than two hand-written connectionDetail("base")/("ebay") calls -- a
      // 3rd channel added to IMPLEMENTED_CHANNELS shows up here with zero further edits.
      const entries = await Promise.all(IMPLEMENTED_CHANNELS.map(async (channel) => [channel, await connectionDetail(channel)] as const));
      return json(200, Object.fromEntries(entries));
    }

    // 請求・設定ページの「接続解除」ボタン。deleteOAuthConnectionsForTenant が
    // oauth_connections の行(暗号化済みトークンそのものを保持)を削除する。削除後は
    // isChannelIsolated/getValidAccessToken が「接続なし」を検知し、次回同期は自然にスキップ
    // される。
    if (method === "POST" && /^\/admin\/oauth\/[^/]+\/disconnect$/.test(path)) {
      const channelParsed = ChannelType.safeParse(path.split("/")[3]);
      if (!channelParsed.success || !IMPLEMENTED_CHANNELS.includes(channelParsed.data)) return json(400, { error: "unknown_channel" });
      const channel = channelParsed.data;
      await deleteOAuthConnectionsForTenant(db, tenantId, channel);
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "oauth_disconnected",
        entityType: "oauth_connection",
        entityId: channel,
      });
      return json(200, { channel, disconnected: true });
    }

    // sync_jobs is the Transactional Outbox table (see product-fetch's insertOutboxJob /
    // dispatchPendingOutboxJobs and packages/db's applySaleWithOutbox) -- it only ever holds
    // rows of type "ai_generate", "ebay_update", or "channel_inventory_push", and its status
    // only ever becomes "pending" -> "completed" (dispatched to SQS) or "failed" (dispatch
    // failed); workers never write back a "processing"/"succeeded" status here (that would be
    // this row's own downstream SQS consumer's job, which this table does not track). Bounded
    // list rather than true pagination, same convention as GET /admin/sync-errors, since a
    // healthy tenant's outbox queue is small by nature (num_pending items, single digits to
    // low hundreds -- never a full product-catalog-sized dataset).
    if (method === "GET" && path === "/admin/sync/jobs") {
      const statusFilter = event.queryStringParameters?.status;
      const rows = await db
        .select()
        .from(syncJobs)
        .where(eq(syncJobs.tenantId, tenantId))
        .orderBy(desc(syncJobs.updatedAt))
        .limit(200);

      const productIds = [...new Set(rows.map((r) => r.productId).filter((id): id is string => Boolean(id)))];
      const products = productIds.length
        ? await db
            .select({ id: productMaster.id, title: productMaster.title, sku: productMaster.sku })
            .from(productMaster)
            .where(and(eq(productMaster.tenantId, tenantId), inArray(productMaster.id, productIds)))
        : [];
      const productById = new Map(products.map((p) => [p.id, p]));

      // Counts reflect the full fetched set, independent of statusFilter -- so switching
      // status tabs never makes the tab counts themselves jump around.
      const counts = {
        all: rows.length,
        pending: rows.filter((r) => r.status === "pending").length,
        completed: rows.filter((r) => r.status === "completed").length,
        failed: rows.filter((r) => r.status === "failed").length,
      };

      const jobs = rows
        .filter((r) => !statusFilter || r.status === statusFilter)
        .map((r) => ({
          id: r.id,
          type: r.type,
          productId: r.productId,
          productTitle: r.productId ? (productById.get(r.productId)?.title ?? null) : null,
          productSku: r.productId ? (productById.get(r.productId)?.sku ?? null) : null,
          status: r.status,
          attempts: r.attempts,
          idempotencyKey: r.idempotencyKey,
          payload: r.payload,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));

      return json(200, { jobs, counts });
    }

    if (method === "POST" && /^\/admin\/sync\/jobs\/[^/]+\/retry$/.test(path)) {
      const id = path.split("/")[4]!;
      const [job] = await db
        .select()
        .from(syncJobs)
        .where(and(eq(syncJobs.tenantId, tenantId), eq(syncJobs.id, id)))
        .limit(1);
      if (!job) return json(404, { error: "not_found" });
      if (job.status !== "failed") return json(400, { error: "job_not_failed" });

      await retryFailedSyncJob(db, tenantId, job);
      await recordAuditLog(db, {
        tenantId,
        actor: actorFromEvent(event),
        action: "sync_job_retried",
        entityType: "sync_job",
        entityId: id,
      });
      return json(200, { status: "pending" });
    }

    if (method === "POST" && path === "/admin/sync/jobs/bulk-retry") {
      const body = JSON.parse(event.body ?? "{}") as { ids?: unknown };
      const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
      if (ids.length === 0) return json(400, { error: "ids_required" });

      const failedJobs = await db
        .select()
        .from(syncJobs)
        .where(and(eq(syncJobs.tenantId, tenantId), inArray(syncJobs.id, ids), eq(syncJobs.status, "failed")));

      for (const row of failedJobs) {
        await retryFailedSyncJob(db, tenantId, row);
        await recordAuditLog(db, {
          tenantId,
          actor: actorFromEvent(event),
          action: "sync_job_retried",
          entityType: "sync_job",
          entityId: row.id,
        });
      }
      return json(200, { retried: failedJobs.length });
    }

    // --- Operator dashboard ("/admin/ops/*"): cross-tenant visibility + action for the
    // platform operator, built so a customer's sync trouble shows up here before they have
    // to email support about it (see requireOperator()'s own doc comment for the access model).

    if (method === "GET" && path === "/admin/ops/tenants") {
      const authError = requireOperator(event);
      if (authError) return authError;
      const summaries = await listTenantsOpsSummary(db);
      return json(200, { tenants: summaries });
    }

    // Cleans up a signup that never completed Stripe Checkout (abandoned trial/test accounts
    // -- e.g. an operator's own live end-to-end signup test). deletePendingTenant (@ai-ec/db)
    // is itself scoped to status='pending_payment' in its WHERE clause, so this can never
    // touch a real paying or formerly-paying tenant even if an operator passes the wrong id;
    // a tenant that ever completed checkout moves to 'active' and stays out of reach here.
    if (method === "DELETE" && /^\/admin\/ops\/tenants\/[^/]+$/.test(path)) {
      const authError = requireOperator(event);
      if (authError) return authError;
      const opsTenantId = path.split("/")[4]!;
      const [tenant] = await db
        .select({ id: tenants.id, status: tenants.status, authUserId: tenants.authUserId })
        .from(tenants)
        .where(eq(tenants.id, opsTenantId))
        .limit(1);
      if (!tenant) return json(404, { error: "not_found" });
      if (tenant.status !== "pending_payment") return json(409, { error: "tenant_not_pending" });

      if (tenant.authUserId) {
        await deleteTenantUser(tenant.authUserId);
      }

      // audit_log.tenant_id references tenants.id with no ON DELETE CASCADE (confirmed live:
      // deletePendingTenant's raw DELETE 500'd with a foreign-key violation on the
      // "terms_accepted" row confirmSignup always writes) -- clear this tenant's own history
      // first. The deletion's own audit entry is recorded with tenantId: null afterward
      // (recordAuditLog's tenantId is nullable precisely for this), since inserting it with
      // a tenantId that no longer exists would hit the identical constraint; entityId keeps
      // the deleted tenant's id in the record regardless.
      await db.delete(auditLog).where(eq(auditLog.tenantId, opsTenantId));
      await deletePendingTenant(db, opsTenantId);
      await recordAuditLog(db, {
        tenantId: null,
        actor: `operator:${actorFromEvent(event)}`,
        action: "pending_tenant_deleted",
        entityType: "tenant",
        entityId: opsTenantId,
      });

      return json(200, { deleted: true });
    }

    // V14.1 収益連動型自動スケーリング: the governor's daily decisions, and the operator's
    // policy (approved budget, bank confirmation, upgrades done). Nothing here spends money
    // or changes any customer's plan; an upgrade is done by the operator in the provider's
    // dashboard and then recorded here in activeUpgrades.
    // Proof the Worker's Cron Trigger runs every scheduled route: each route's last success
    // and last failure (scheduled_runs, written by apps/admin lib/invoke-job-route.ts).
    if (method === "GET" && path === "/admin/ops/scheduled-runs") {
      const authError = requireOperator(event);
      if (authError) return authError;
      const rows = await listScheduledRuns(db);
      return json(200, {
        now: new Date().toISOString(),
        runs: rows.map((r) => ({
          route: r.route,
          lastOkAt: r.lastOkAt?.toISOString() ?? null,
          lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
          lastError: r.lastError,
          lastDurationMs: r.lastDurationMs,
          consecutiveFailures: r.consecutiveFailures,
        })),
      });
    }

    if (method === "GET" && path === "/admin/ops/scaling") {
      const authError = requireOperator(event);
      if (authError) return authError;
      const [policy, history, state] = await Promise.all([getScalingPolicy(db), getScalingHistory(db, 40), getServiceState(db)]);
      return json(200, { policy, history, latest: history.at(-1) ?? null, business: businessNumbers(history), serviceState: state, upgradeOptions: upgradeOptions() });
    }

    if (method === "PATCH" && path === "/admin/ops/scaling-policy") {
      const authError = requireOperator(event);
      if (authError) return authError;
      const body = JSON.parse(event.body ?? "{}") as Record<string, unknown>;
      const before = await getScalingPolicy(db);
      const parsed = ScalingPolicy.safeParse({ ...before, ...body });
      if (!parsed.success) return json(400, { error: "invalid_scaling_policy", issues: parsed.error.issues.map((i) => i.message) });
      const saved = await setScalingPolicy(db, parsed.data, actorFromEvent(event));
      await recordAuditLog(db, {
        tenantId: null,
        actor: actorFromEvent(event),
        action: "scaling_policy_updated",
        entityType: "platform",
        entityId: "scaling_policy",
        before,
        after: saved,
      });
      return json(200, { policy: saved });
    }

    if (method === "GET" && /^\/admin\/ops\/tenants\/[^/]+\/sync-errors$/.test(path)) {
      const authError = requireOperator(event);
      if (authError) return authError;
      const opsTenantId = path.split("/")[4]!;
      return json(200, { syncErrors: await listSyncErrors(db, opsTenantId, { resolved: false }) });
    }

    // Mirrors POST /admin/sync-errors/{id}/retry exactly, just scoped to an operator-chosen
    // tenantId from the path instead of the caller's own claim.
    if (method === "POST" && /^\/admin\/ops\/tenants\/[^/]+\/sync-errors\/[^/]+\/retry$/.test(path)) {
      const authError = requireOperator(event);
      if (authError) return authError;
      const [, , , , opsTenantId, , id] = path.split("/");
      const result = await retrySyncError(db, opsTenantId!, id!);
      if (result !== "queued") return json(RETRY_ERROR_STATUS[result], { error: result });

      await recordAuditLog(db, {
        tenantId: opsTenantId!,
        actor: `operator:${actorFromEvent(event)}`,
        action: "sync_error_retried",
        entityType: "sync_error",
        entityId: id!,
      });

      return json(202, { status: "retry_queued" });
    }

    // isChannelIsolated (packages/db/channel-isolation.ts) is deliberately stateless -- it
    // recomputes isolation from recent sync_errors every time, rather than persisting an
    // "isolated" flag anywhere to remember to clear. So "clear isolation" for an operator
    // really means: stop those specific errors from counting toward the window any longer,
    // i.e. mark them resolved. The next isChannelIsolated check then sees none and lifts
    // isolation immediately, instead of waiting for the window to age out on its own.
    if (method === "POST" && /^\/admin\/ops\/tenants\/[^/]+\/channel-isolation\/[^/]+\/clear$/.test(path)) {
      const authError = requireOperator(event);
      if (authError) return authError;
      const [, , , , opsTenantId, , channel] = path.split("/");
      const channelParsed = ChannelType.safeParse(channel);
      if (!channelParsed.success || !IMPLEMENTED_CHANNELS.includes(channelParsed.data)) return json(400, { error: "unknown_channel" });

      await db
        .update(syncErrors)
        .set({ resolved: true })
        .where(and(eq(syncErrors.tenantId, opsTenantId!), eq(syncErrors.channel, channelParsed.data), eq(syncErrors.resolved, false)));

      await recordAuditLog(db, {
        tenantId: opsTenantId!,
        actor: `operator:${actorFromEvent(event)}`,
        action: "channel_isolation_cleared",
        entityType: "channel",
        entityId: channelParsed.data,
      });

      return json(200, { channel: channelParsed.data, cleared: true });
    }

    // --- Commercial-features round: unified commerce dashboard (UI, item requested separately) ---

    if (method === "GET" && path === "/admin/commerce-dashboard") {
      const limit = boundedDashboardLimit(event.queryStringParameters?.limit, 100, 100);
      if (limit === null) return json(400, { error: "invalid_limit" });
      const usdPerJpy = await currentFxRate();
      return json(200, { ...(await listCommerceProducts(db, tenantId, usdPerJpy, limit)), usdPerJpy });
    }

    // --- Dashboard summary (UI): month-to-date/previous-month KPIs, a daily revenue/profit
    // trend, recent orders, and an inventory rollup, all in one call for the dashboard page. ---

    if (method === "GET" && path === "/admin/dashboard/summary") {
      const TREND_DAYS = 14;
      // A dashboard-wide inventory rollup costs one breakdown call per product (same N+1
      // pattern /admin/commerce-dashboard already accepts) -- bounded the same way, via an
      // overridable default, rather than left unbounded for a large catalog.
      const productLimit = boundedDashboardLimit(event.queryStringParameters?.productLimit, 100, 100);
      if (productLimit === null) return json(400, { error: "invalid_product_limit" });

      const now = new Date();
      const monthStart = startOfJstMonth(now);
      const prevMonthStart = startOfJstMonth(now, -1);
      const trendStart = new Date(startOfJstDay(now).getTime() - (TREND_DAYS - 1) * DAY_MS);
      const since = trendStart < prevMonthStart ? trendStart : prevMonthStart;

      const usdPerJpy = await currentFxRate();
      const relevantOrders = await db
        .select()
        .from(orders)
        .where(and(eq(orders.tenantId, tenantId), gte(orders.placedAt, since)));
      // Only what the recent-orders list shows (title/SKU): the full rows carry every image
      // URL and description, which cost CPU to parse for nothing.
      const products = await db
        .select({ id: productMaster.id, title: productMaster.title, sku: productMaster.sku })
        .from(productMaster)
        .where(eq(productMaster.tenantId, tenantId))
        .limit(productLimit);
      const productById = new Map(products.map((p) => [p.id, p]));

      // Computed once per order (rather than re-derived every time it's touched below) so a
      // single order's profit is asked of getLiveOrderProfit exactly once.
      const profitByOrderId = new Map(
        relevantOrders.map((order) => {
          const live = getLiveOrderProfit(order, usdPerJpy);
          return [
            order.id,
            {
              revenueUsdCents: live.revenueUsdCents,
              netProfitUsdCents: order.profitFinalizedAt ? (order.finalizedNetProfitUsdCents ?? 0) : live.netProfitUsdCents,
            },
          ];
        }),
      );
      const profitFor = (order: (typeof relevantOrders)[number]) => profitByOrderId.get(order.id)!;

      const summarize = (rows: typeof relevantOrders) => {
        let revenueUsdCents = 0;
        let netProfitUsdCents = 0;
        const ordersByChannel: Record<string, number> = {};
        for (const order of rows) {
          const p = profitFor(order);
          revenueUsdCents += p.revenueUsdCents;
          netProfitUsdCents += p.netProfitUsdCents;
          ordersByChannel[order.channel] = (ordersByChannel[order.channel] ?? 0) + 1;
        }
        return {
          revenueUsdCents,
          netProfitUsdCents,
          profitMarginBasisPoints: revenueUsdCents > 0 ? Math.round((netProfitUsdCents / revenueUsdCents) * 10000) : null,
          orderCount: rows.length,
          ordersByChannel,
        };
      };

      const sales = relevantOrders.filter(countsAsSale); // recentOrders also shows the cancelled ones
      const currentMonthOrders = sales.filter((o) => o.placedAt >= monthStart);
      const previousMonthOrders = sales.filter((o) => o.placedAt >= prevMonthStart && o.placedAt < monthStart);

      const trend: Array<{
        date: string;
        revenueUsdCents: number;
        netProfitUsdCents: number;
        channelRevenueUsdCents: Record<string, number>;
        channelNetProfitUsdCents: Record<string, number>;
      }> = [];
      for (let i = 0; i < TREND_DAYS; i++) {
        const dayStart = new Date(trendStart.getTime() + i * 24 * 60 * 60 * 1000);
        const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
        const dayOrders = sales.filter((o) => o.placedAt >= dayStart && o.placedAt < dayEnd);
        let revenueUsdCents = 0;
        let netProfitUsdCents = 0;
        const channelRevenueUsdCents: Record<string, number> = {};
        const channelNetProfitUsdCents: Record<string, number> = {};
        for (const order of dayOrders) {
          const p = profitFor(order);
          revenueUsdCents += p.revenueUsdCents;
          netProfitUsdCents += p.netProfitUsdCents;
          channelRevenueUsdCents[order.channel] = (channelRevenueUsdCents[order.channel] ?? 0) + p.revenueUsdCents;
          channelNetProfitUsdCents[order.channel] = (channelNetProfitUsdCents[order.channel] ?? 0) + p.netProfitUsdCents;
        }
        trend.push({
          date: jstDate(dayStart),
          revenueUsdCents,
          netProfitUsdCents,
          channelRevenueUsdCents,
          channelNetProfitUsdCents,
        });
      }

      const recentOrders = [...relevantOrders]
        .sort((a, b) => b.placedAt.getTime() - a.placedAt.getTime())
        .slice(0, 5)
        .map((o) => {
          const product = productById.get(o.productId);
          return {
            id: o.id,
            productId: o.productId,
            productTitle: product?.title ?? null,
            sku: product?.sku ?? null,
            channel: o.channel,
            revenueUsdCents: profitFor(o).revenueUsdCents,
            status: o.status,
            placedAt: o.placedAt.toISOString(),
          };
        });

      // Same totals as summing getInventoryBreakdown over these products (available =
      // inventory_master.quantity; a product with no inventory row is skipped), in one query
      // instead of four per product (STATE.md decision 55).
      const { totalAvailable, lowStockCount } = await getInventoryTotals(
        db,
        tenantId,
        products.map((p) => p.id),
      );

      // Dashboard KPI row (UI): a real rolling 24h window, distinct from the calendar-day
      // trend buckets above -- computed from relevantOrders (already covers this range,
      // since `since` is always at least a full month back) rather than a separate query.
      const last24hStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const last24hOrders = sales.filter((o) => o.placedAt >= last24hStart);
      const last24h = {
        revenueUsdCents: last24hOrders.reduce((sum, o) => sum + profitFor(o).revenueUsdCents, 0),
        orderCount: last24hOrders.length,
      };

      // "公開中eBay出品数" KPI: a real count, not the commerce-dashboard's per-product N+1
      // breakdown (that endpoint answers a different question -- this dashboard just needs
      // the one number).
      const ebayPublishedCount = await countChannelListingsByStatus(db, tenantId, "ebay", "published");
      // The home screen shows both sides, so a BASE shop is not left looking at "eBay 0".
      const basePublishedCount = await countChannelListingsByStatus(db, tenantId, "base", "published");

      // Per-channel "最終同期" timestamp for the sync-topology card, from the same table's
      // own bookkeeping (channel_listings.last_synced_at) rather than a guessed cadence.
      const lastSyncedRows = await db
        .select({ channel: channelListings.channel, lastSyncedAt: sql<string | null>`max(${channelListings.lastSyncedAt})` })
        .from(channelListings)
        .where(eq(channelListings.tenantId, tenantId))
        .groupBy(channelListings.channel);
      const lastSyncedByChannel = Object.fromEntries(lastSyncedRows.map((r) => [r.channel, r.lastSyncedAt]));

      return json(200, {
        currentMonth: summarize(currentMonthOrders),
        previousMonth: summarize(previousMonthOrders),
        trend,
        recentOrders,
        inventory: { totalAvailable, lowStockCount },
        last24h,
        ebayPublishedCount,
        basePublishedCount,
        lastSyncedAt: { base: lastSyncedByChannel.base ?? null, ebay: lastSyncedByChannel.ebay ?? null },
      });
    }

    return json(404, { error: "route_not_found" });
  } catch (err) {
    if (err instanceof MissingTenantClaimError) {
      return json(403, { error: "missing_tenant_claim" });
    }
    // Told apart, so that a screen asks to sign in again only when that helps.
    const refusal = (err as Partial<CallerRefusedError>).refusal;
    if (refusal === "unavailable") {
      console.error("admin-api: sign-in not checked", (err as Error).message);
      return json(503, { error: "sign_in_unavailable", message: "いまログインを確かめられません。少し待ってから、もう一度お試しください。" });
    }
    if (refusal === "sign_in") return json(401, { error: "sign_in_required" });
    // A V2 feature deployed before its migration (0038-0040): say so plainly instead of a
    // database error. Nothing was written (the statement that needed the table failed first).
    if (isUndefinedTable(err)) {
      console.error("admin-api: table not migrated yet", method, path);
      return json(503, { error: "feature_not_ready", message: "この機能は準備中です（データベースの更新待ち）。運営の対応後にお使いいただけます。" });
    }
    if (err instanceof NotFoundError) return json(404, { error: `${err.kind}_not_found` });
    if (isMalformedId(err)) return json(404, { error: "not_found" });
    // The text stays in the log: it can be the SQL of a failed query with its values.
    console.error("admin-api: request failed", method, path, (err as Error).message);
    return json(500, { error: "internal_error" });
  }
}
