import { BaseAdapter } from "@ai-ec/adapter-base";
import { EbayApiError } from "@ai-ec/adapter-ebay";
import { contentHash, DEFAULT_SCALING_POLICY, listingFeeHoldMessage } from "@ai-ec/core";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class UserAlreadyExistsErrorFake extends Error {}
const deleteTenantUserMock = vi.fn().mockResolvedValue(undefined);
const createTenantUserMock = vi.fn().mockResolvedValue({ userId: "auth-user-1" });

/**
 * The real verifyBearerToken makes a network call to Supabase Auth -- here it instead
 * decodes the fake "claims" JSON that makeEvent's `Authorization` header carries, so every
 * existing test keeps authenticating exactly as it did when claims came from API Gateway's
 * (Cognito-backed) authorizer. Missing/absent tenant_id is surfaced as a rejected promise,
 * matching the real function's "throws on anything not verifiable" contract -- it's
 * handler.ts's own verifyAndCacheIdentity that turns that into the fail-closed 403.
 */
const verifyBearerTokenMock = vi.fn(async (authHeader?: string) => {
  if (!authHeader?.startsWith("Bearer ")) throw new Error("Missing or malformed Authorization header");
  const claims = JSON.parse(authHeader.slice("Bearer ".length)) as Record<string, string>;
  return { userId: "auth-user-1", email: claims.email ?? "", tenantId: claims["custom:tenant_id"] };
});

const getShopHealthMock = vi.fn();
const listShopAuditLogMock = vi.fn();
const listReviewDraftsMock = vi.fn();
const listSyncJobsMock = vi.fn();
const computeSyncConfidenceMock = vi.fn().mockResolvedValue({
  channel: "ebay",
  score: 100,
  windowHours: 24,
  successCount: 0,
  failureCount: 0,
  outOfOrderEventCount: 0,
  totalEventCount: 0,
});

const computeDynamicSafetyStockMock = vi.fn().mockResolvedValue({
  productId: "product-1",
  channel: "ebay",
  recommendedBuffer: 0,
  salesPerDay: 0,
  windowDays: 7,
  pollIntervalMinutes: 1,
  confidenceScore: 100,
  riskMultiplier: 1,
});

const reconstructInventoryMock = vi.fn().mockResolvedValue({
  reconstructedQuantity: 3,
  currentQuantity: 3,
  drifted: false,
  eventsReplayed: 1,
});

const applyReconstructedInventoryMock = vi.fn().mockResolvedValue({
  reconstructedQuantity: 3,
  currentQuantity: 3,
  drifted: false,
  eventsReplayed: 1,
  applied: false,
});

const predictStockoutRiskMock = vi.fn().mockResolvedValue({
  productId: "product-1",
  daysUntilStockout: null,
  highRisk: false,
  salesPerDay: 0,
  currentQuantity: 5,
  windowDays: 7,
});

const traceSyncHistoryMock = vi.fn().mockResolvedValue({ productId: "product-1", entries: [] });

const finalizeOrderProfitMock = vi.fn();
const findStaleProductsMock = vi.fn();
const listCommerceProductsMock = vi.fn();
const lastSaleDatesMock = vi.fn(async (..._args: unknown[]) => new Map<string, Date>());
const getInventoryBreakdownMock = vi.fn();
const listCatalogProductsMock = vi.fn();
const getLiveOrderProfitMock = vi.fn();
const getSnsContentMock = vi.fn();
const listOrdersForProductMock = vi.fn();
const markSnsStatusMock = vi.fn();
const transitionOrderStatusMock = vi.fn();
const upsertSnsScriptMock = vi.fn();
const computeChannelSyncStateMock = vi.fn();
const onEbayNowMock = vi.fn().mockResolvedValue({ base: 0, ebay: 0 });
const getLatestSyncedAtMock = vi.fn().mockResolvedValue(null);
const getTenantBillingStatusMock = vi.fn().mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
const countProductsMock = vi.fn().mockResolvedValue(0);
const countManagedProductsMock = vi.fn().mockResolvedValue(0);
const archiveProductMock = vi.fn();
const listProductChangesMock = vi.fn().mockResolvedValue([]);
const editProductMock = vi.fn();
const retryProductChangeMock = vi.fn();
let productBusy = false;
vi.mock("./in-turn.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./in-turn.js")>();
  return {
    ...actual,
    inTurn: async (_db: unknown, _tenantId: string, _productId: string, work: () => Promise<unknown>) => {
      if (productBusy) throw new actual.ProductBusyError();
      return work();
    },
  };
});
vi.mock("./product-edit.js", async (importOriginal) => {
  // The real validation and error type; the edit itself (BASE, eBay, Postgres) is covered by
  // product-edit.pg.test.ts.
  const actual = await importOriginal<typeof import("./product-edit.js")>();
  return {
    ...actual,
    editProduct: (...args: unknown[]) => editProductMock(...args),
    retryProductChange: (...args: unknown[]) => retryProductChangeMock(...args),
  };
});
const publishNewListingMock = vi.fn();
const startNewListingMock = vi.fn();
const saveNewListingMock = vi.fn();
const newListingPhotoSlotsMock = vi.fn();
const discardListingMock = vi.fn();
vi.mock("./new-listing.js", async (importOriginal) => {
  // The real validation, view and error type; the flow itself (BASE, storage, Postgres) is
  // covered by new-listing.pg.test.ts.
  const actual = await importOriginal<typeof import("./new-listing.js")>();
  return {
    ...actual,
    publishNewListing: (...args: unknown[]) => publishNewListingMock(...args),
    startNewListing: (...args: unknown[]) => startNewListingMock(...args),
    saveNewListing: (...args: unknown[]) => saveNewListingMock(...args),
    newListingPhotoSlots: (...args: unknown[]) => newListingPhotoSlotsMock(...args),
    discardListing: (...args: unknown[]) => discardListingMock(...args),
  };
});
const getNewListingMock = vi.fn().mockResolvedValue(null);
const listNewListingsMock = vi.fn().mockResolvedValue([]);
const signedReadUrlsMock = vi.fn(async (paths: string[]) => paths.map((p) => `https://storage.test/${p}`));
const unarchiveProductMock = vi.fn();
const countProductsByStatusMock = vi.fn().mockResolvedValue(0);
const countWaitingForApprovalMock = vi.fn().mockResolvedValue(0);
const countChannelListingsByStatusMock = vi.fn().mockResolvedValue(0);
const getMonthlyAiGenerationCountMock = vi.fn().mockResolvedValue(0);
const getMonthlyEbaySyncCountMock = vi.fn().mockResolvedValue(0);
const getMonthlyPhotoUploadCountMock = vi.fn().mockResolvedValue(0);
const listTenantsOpsSummaryMock = vi.fn().mockResolvedValue([]);
const deletePendingTenantMock = vi.fn().mockResolvedValue(undefined);
const getTenantMarginHistoryMock = vi.fn().mockResolvedValue({ avgMarkupRatio: null, sampleSize: 0 });
const markEbayTrackingSyncedMock = vi.fn().mockResolvedValue(undefined);
const setEbayOrderTrackingMock = vi.fn();
const resolveTrackingErrorsMock = vi.fn().mockResolvedValue(undefined);
const insertSyncJobMock = vi.fn().mockResolvedValue({ id: "job-1", attempts: 0 });
const markSyncJobCompletedMock = vi.fn().mockResolvedValue(undefined);
const markSyncJobFailedMock = vi.fn().mockResolvedValue(undefined);
const AI_RESERVATION = { tenantId: "tenant-a", reservedAt: new Date(0), reservedMilliJpy: 3600 };
const admitAiProcessingMock = vi.fn().mockResolvedValue({ ok: true, reservation: AI_RESERVATION });
const releaseAiProcessingMock = vi.fn().mockResolvedValue(undefined);
const settleAiCallsMock = vi.fn().mockResolvedValue(600);
const getAiUsageMock = vi.fn().mockResolvedValue({ monthCount: 0, dayCount: 0, monthCostMilliJpy: 0 });

class InvalidOrderTransitionErrorFake extends Error {}
class DdpConfirmationRequiredErrorFake extends Error {
  constructor(readonly reasonJa: string) {
    super("DDP compliance confirmation is required before marking this order SHIPPED");
  }
}
class OrderStatusConflictErrorFake extends Error {}
class OrderPriceUnknownErrorFake extends Error {}

const AP_OFF = { enabled: false, acknowledgedListingFees: false, minPriceJpy: null, maxPriceJpy: null, maxPerDay: 50, allowSellerStatedBrands: false };
const getAutoPublishPolicyMock = vi.fn().mockResolvedValue(AP_OFF);
const setAutoPublishPolicyMock = vi.fn().mockResolvedValue(undefined);
const listSyncErrorsMock = vi.fn().mockResolvedValue([]);
const getSyncErrorMock = vi.fn().mockResolvedValue(null);
const closeSyncErrorMock = vi.fn().mockResolvedValue(1);
const getAutoPublishedTodayMock = vi.fn().mockResolvedValue(0);
const SERVICE_NORMAL = { serviceMode: "normal", signupsOpen: true, reason: null };
const getServiceStateMock = vi.fn().mockResolvedValue(SERVICE_NORMAL);
const getScalingPolicyMock = vi.fn();
const listCustomerUseMock = vi.fn();
const measureCapacityAdmissionMock = vi.fn();
const setScalingPolicyMock = vi.fn();
const getScalingHistoryMock = vi.fn().mockResolvedValue([]);
const cancelScheduledPublishMock = vi.fn().mockResolvedValue(false);
const scheduledPublishesMock = vi.fn().mockResolvedValue(new Map());
const schedulePublishMock = vi.fn().mockResolvedValue(undefined);
const hasListingTemplateMock = vi.fn().mockResolvedValue(false);
let openShortagesFake = new Map<string, unknown>();
const readBackupPageMock = vi.fn();
const recordBackupSavedMock = vi.fn();
vi.mock("@ai-ec/db", () => ({
  withTenantLock: (db: unknown, _tenantId: string, work: (tx: unknown) => unknown) => work(db),
  openShortages: async () => openShortagesFake,
  isEbaySandboxImage: (url: string) => url.startsWith("https://i.sandbox.ebayimg.com/"),
  replaceAppProductImages: async () => true,
  NotFoundError: class NotFoundErrorFake extends Error {},
  isMalformedId: () => false,
  isUndefinedTable: (err: unknown) => (err as { code?: string } | null)?.code === "42P01",
  hasListingTemplate: (...args: unknown[]) => hasListingTemplateMock(...args),
  getNewListing: (...args: unknown[]) => getNewListingMock(...args),
  listNewListings: (...args: unknown[]) => listNewListingsMock(...args),
  clearAutoReprice: async () => undefined,
  detectPriceAnomaly: () => ({ anomalous: false }),
  priceSwingToAsk: async () => null,
  listProductCandidates: async () => ({ candidates: [{ sku: "base-1", title: "t", pinnedAt: null }], found: 1, total: 1, pinned: 0 }),
  productSlots: async (_db: unknown, _t: string, limit: number) => ({ used: 20, limit, free: 0 }),
  setCandidatePinned: async (_db: unknown, _t: string, sku: string) => sku !== "base-404",
  setProductSelectionMode: async () => undefined,
  unimportProduct: async (_db: unknown, _t: string, id: string) =>
    id === "live" ? { ok: false, error: "listed_elsewhere" } : { ok: true, sku: "base-9" },
  getTodaySummary: async () => ({
    unshipped: { count: 1, oldestPlacedAt: new Date("2026-12-10T00:00:00Z"), overdueCount: 1, oldest: [{ orderId: "o1", productId: "p1", title: "t", channel: "ebay", externalOrderId: "x", status: "PAID", placedAt: new Date("2026-12-10T00:00:00Z"), shipToCountryCode: "US" }] },
    trackingNotSynced: 0,
    listingHolds: 2,
    priceHolds: 0,
    pausedForLoss: 0,
    syncErrors: 3,
    profitPolicySet: false,
  }),
  getProfitPolicy: (...args: unknown[]) => getProfitPolicyMock(...args),
  saveEbayBuyerShipping: (...args: unknown[]) => saveEbayBuyerShippingMock(...args),
  // the real one, on the fake rows
  getPricingDefaults: async (...args: Parameters<typeof import("@ai-ec/db").getPricingDefaults>) =>
    (await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db")).getPricingDefaults(...args),
  setProfitPolicy: (...args: unknown[]) => setProfitPolicyMock(...args),
  getRepricesToday: async () => 0,
  loadGuardProduct: async (_db: unknown, _t: string, p: { priceJpy: number; costJpy: number | null }) => ({
    priceJpy: p.priceJpy,
    costJpy: p.costJpy,
    intlShipping: { jpy: 2000 },
    domesticShippingJpy: 600,
  }),
  getServiceState: (...args: unknown[]) => getServiceStateMock(...args),
  getScalingPolicy: (...args: unknown[]) => getScalingPolicyMock(...args),
  listCustomerUse: (...args: unknown[]) => listCustomerUseMock(...args),
  measureCapacityAdmission: (...args: unknown[]) => measureCapacityAdmissionMock(...args),
  setScalingPolicy: (...args: unknown[]) => setScalingPolicyMock(...args),
  getScalingHistory: (...args: unknown[]) => getScalingHistoryMock(...args),
  getAutoPublishPolicy: (...args: unknown[]) => getAutoPublishPolicyMock(...args),
  setAutoPublishPolicy: (...args: unknown[]) => setAutoPublishPolicyMock(...args),
  getAutoPublishedToday: (...args: unknown[]) => getAutoPublishedTodayMock(...args),
  listListingHolds: (...args: unknown[]) => listListingHoldsMock(...args),
  aspectSpecsCacheKey: (id: string) => `aspectspec:v1:${id}`,
  readTaxonomyCache: (...args: unknown[]) => readTaxonomyCacheMock(...args),
  setMerchantAspects: (...args: unknown[]) => setMerchantAspectsMock(...args),
  BACKUP_FORMAT: "f/1",
  BACKUP_TABLES: ["tenants", "orders"],
  isBackupTable: (t: string) => t === "tenants" || t === "orders",
  lastBackupSavedAt: async () => null,
  readBackupPage: (...args: unknown[]) => readBackupPageMock(...args),
  recordBackupSaved: (...args: unknown[]) => recordBackupSavedMock(...args),
  listScheduledRuns: async () => [
    { route: "/api/cron/price-guard", lastOkAt: new Date("2026-12-15T12:23:00Z"), lastErrorAt: null, lastError: null, lastDurationMs: 310, consecutiveFailures: 0, updatedAt: new Date() },
  ],
  productMaster: {},
  listingHolds: {},
  channelListings: { productId: "productId" },
  tenants: { id: "id", status: "status", contactEmail: "contactEmail", ebayFulfillmentPolicyId: "ebayFulfillmentPolicyId", ebayPaymentPolicyId: "ebayPaymentPolicyId", ebayReturnPolicyId: "ebayReturnPolicyId" },
  inventoryMaster: {},
  syncErrors: { createdAt: "createdAt" },
  syncJobs: {},
  auditLog: { createdAt: "createdAt", tenantId: "tenantId" },
  orders: {},
  aiListingDraft: { createdAt: "createdAt" },
  oauthConnections: { updatedAt: "updatedAt" },
  getLatestSyncedAt: (...args: unknown[]) => getLatestSyncedAtMock(...args),
  listShopAuditLog: (...args: unknown[]) => listShopAuditLogMock(...args),
  // How the two lists choose their rows is checked in cut-lists.pg.test.ts.
  listReviewDrafts: (...args: unknown[]) => listReviewDraftsMock(...args),
  listSyncJobs: (...args: unknown[]) => listSyncJobsMock(...args),
  // The searches themselves are checked in search.pg.test.ts.
  searchCondition: () => undefined,
  getShopHealth: (...args: unknown[]) => getShopHealthMock(...args),
  computeSyncConfidence: (...args: unknown[]) => computeSyncConfidenceMock(...args),
  computeDynamicSafetyStock: (...args: unknown[]) => computeDynamicSafetyStockMock(...args),
  reconstructInventory: (...args: unknown[]) => reconstructInventoryMock(...args),
  applyReconstructedInventory: (...args: unknown[]) => applyReconstructedInventoryMock(...args),
  predictStockoutRisk: (...args: unknown[]) => predictStockoutRiskMock(...args),
  traceSyncHistory: (...args: unknown[]) => traceSyncHistoryMock(...args),
  finalizeOrderProfit: (...args: unknown[]) => finalizeOrderProfitMock(...args),
  findStaleProducts: (...args: unknown[]) => findStaleProductsMock(...args),
  orderStatusCondition: () => undefined,
  listSyncErrors: (...args: unknown[]) => listSyncErrorsMock(...args),
  getSyncError: (...args: unknown[]) => getSyncErrorMock(...args),
  closeSyncError: (...args: unknown[]) => closeSyncErrorMock(...args),
  listCommerceProducts: (...args: unknown[]) => listCommerceProductsMock(...args),
  lastSaleDates: (...args: unknown[]) => lastSaleDatesMock(...args),
  getInventoryBreakdown: (...args: unknown[]) => getInventoryBreakdownMock(...args),
  listCatalogProducts: (...args: unknown[]) => listCatalogProductsMock(...args),
  BASE_LISTING_STATES: ["published", "hidden", "none", "waiting", "failed", "gone"],
  CATALOG_VIEWS: ["both", "base_only", "ebay_only", "nowhere", "sold_out", "attention", "gone"],
  getLiveOrderProfit: (...args: unknown[]) => getLiveOrderProfitMock(...args),
  getSnsContent: (...args: unknown[]) => getSnsContentMock(...args),
  InvalidOrderTransitionError: InvalidOrderTransitionErrorFake,
  DdpConfirmationRequiredError: DdpConfirmationRequiredErrorFake,
  OrderStatusConflictError: OrderStatusConflictErrorFake,
  OrderPriceUnknownError: OrderPriceUnknownErrorFake,
  PROFIT_AFFECTING_EXTRA_KEYS: [
    "returnAmountUsdCents",
    "ebayFeeUsdCents",
    "paymentFeeUsdCents",
    "shippingCostJpy",
    "adSpendUsdCents",
    "fxCostUsdCents",
  ],
  profitColumns: {},
  listOrdersForProduct: (...args: unknown[]) => listOrdersForProductMock(...args),
  markSnsStatus: (...args: unknown[]) => markSnsStatusMock(...args),
  transitionOrderStatus: (...args: unknown[]) => transitionOrderStatusMock(...args),
  upsertSnsScript: (...args: unknown[]) => upsertSnsScriptMock(...args),
  computeChannelSyncState: (...args: unknown[]) => computeChannelSyncStateMock(...args),
  onEbayNow: (...args: unknown[]) => onEbayNowMock(...args),
  getTenantBillingStatus: (...args: unknown[]) => getTenantBillingStatusMock(...args),
  // Same logic as @ai-ec/db's real effectiveBillingStatus (pure; tested there).
  effectiveBillingStatus: (row: { status: string; trialEndsAt?: Date | null }) =>
    row.status === "trialing" && (!row.trialEndsAt || row.trialEndsAt.getTime() <= Date.now()) ? "trial_expired" : row.status,
  countProducts: (...args: unknown[]) => countProductsMock(...args),
  countManagedProducts: (...args: unknown[]) => countManagedProductsMock(...args),
  archiveProduct: (...args: unknown[]) => archiveProductMock(...args),
  listProductChanges: (...args: unknown[]) => listProductChangesMock(...args),
  unarchiveProduct: (...args: unknown[]) => unarchiveProductMock(...args),
  countProductsByStatus: (...args: unknown[]) => countProductsByStatusMock(...args),
  countWaitingForApproval: (...args: unknown[]) => countWaitingForApprovalMock(...args),
  countChannelListingsByStatus: (...args: unknown[]) => countChannelListingsByStatusMock(...args),
  getMonthlyAiGenerationCount: (...args: unknown[]) => getMonthlyAiGenerationCountMock(...args),
  getAiUsage: (...args: unknown[]) => getAiUsageMock(...args),
  getMonthlyEbaySyncCount: (...args: unknown[]) => getMonthlyEbaySyncCountMock(...args),
  getMonthlyPhotoUploadCount: (...args: unknown[]) => getMonthlyPhotoUploadCountMock(...args),
  listTenantsOpsSummary: (...args: unknown[]) => listTenantsOpsSummaryMock(...args),
  deletePendingTenant: (...args: unknown[]) => deletePendingTenantMock(...args),
  getTenantMarginHistory: (...args: unknown[]) => getTenantMarginHistoryMock(...args),
  markEbayTrackingSynced: (...args: unknown[]) => markEbayTrackingSyncedMock(...args),
  approvedContentKey: async () => "approved-1",
  contentToApprove: async (_db: unknown, _tenant: string, _product: string, seen: string | null) => ({ key: "approved-1", changed: seen === OLD_DRAFT }),
  cancelScheduledPublish: (...args: unknown[]) => cancelScheduledPublishMock(...args),
  scheduledPublishes: (...args: unknown[]) => scheduledPublishesMock(...args),
  schedulePublish: (...args: unknown[]) => schedulePublishMock(...args),
  setEbayOrderTracking: (...args: unknown[]) => setEbayOrderTrackingMock(...args),
  setOrderCost: vi.fn(),
  resolveTrackingErrors: (...args: unknown[]) => resolveTrackingErrorsMock(...args),
  insertSyncJob: (...args: unknown[]) => insertSyncJobMock(...args),
  markSyncJobCompleted: (...args: unknown[]) => markSyncJobCompletedMock(...args),
  markSyncJobFailed: (...args: unknown[]) => markSyncJobFailedMock(...args),
  DEFAULT_NOTIFICATION_PREFERENCES: {
    inventoryDiffAlert: true,
    aiDraftCompleted: true,
    billingNotice: true,
    oauthExpiryNotice: true,
    importantNotice: true,
  },
  resolveNotificationPreferences: (stored: Record<string, boolean> | null | undefined) => ({
    inventoryDiffAlert: true,
    aiDraftCompleted: true,
    billingNotice: true,
    oauthExpiryNotice: true,
    importantNotice: true,
    ...(stored ?? {}),
  }),
}));

const createPlatformAiClientMock = vi.fn().mockReturnValue({ generateJson: vi.fn() });
const generateSnsScriptMock = vi.fn();
const suggestStaleProductImprovementMock = vi.fn();
class FakeAiCapacityError extends Error {
  constructor(
    readonly reason: "busy" | "free_pool_spent",
    readonly retryAt: Date,
  ) {
    super(`ai capacity: ${reason}`);
  }
}
class FakePhotoAnalysisValidationError extends Error {}
const analyzeProductPhotosMock = vi.fn();
vi.mock("@ai-ec/ai", () => ({
  AiCapacityError: FakeAiCapacityError,
  PhotoAnalysisValidationError: FakePhotoAnalysisValidationError,
  PHOTO_ANALYSIS_MAX_IMAGES: 6,
  analyzeProductPhotos: (...args: unknown[]) => analyzeProductPhotosMock(...args),
  generateSnsScript: (...args: unknown[]) => generateSnsScriptMock(...args),
  suggestStaleProductImprovement: (...args: unknown[]) => suggestStaleProductImprovementMock(...args),
  meterModelClient: (client: unknown) => ({ client, calls: [] }),
}));

const enqueueMock = vi.fn().mockResolvedValue(undefined);
const listListingHoldsMock = vi.fn().mockResolvedValue([]);
const readTaxonomyCacheMock = vi.fn().mockResolvedValue(undefined);
const setMerchantAspectsMock = vi.fn(async (...args: unknown[]): Promise<Record<string, string> | null> => args[3] as Record<string, string>);
const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const getQueueUrlsMock = vi.fn(() => ({
  aiGenerate: "ai-generate-url",
  ebaySync: "ebay-sync-url",
  shopifySync: "shopify-sync-url",
  inventorySync: "inventory-sync-url",
}));
let fakeDb: unknown;
const getDbMock = vi.fn(() => fakeDb);
const getAppCredentialsMock = vi.fn().mockResolvedValue({ clientId: "cid" });
const requireCloudFrontOriginMock = vi.fn((_event: unknown) => null as { statusCode: number; body?: string } | null);
const billingPortalSessionsCreateMock = vi.fn().mockResolvedValue({ url: "https://billing.stripe.example/session" });
const customersRetrieveMock = vi.fn().mockResolvedValue({ deleted: false, invoice_settings: { default_payment_method: null } });
const invoicesListMock = vi.fn().mockResolvedValue({ data: [] });
const subscriptionsRetrieveMock = vi.fn().mockResolvedValue({
  cancel_at_period_end: false,
  items: { data: [{ current_period_end: 1735689600, price: { unit_amount: 980000, currency: "usd", recurring: { interval: "month" } } }] },
});
const subscriptionsUpdateMock = vi.fn().mockResolvedValue({
  cancel_at_period_end: true,
  items: { data: [{ current_period_end: 1735689600 }] },
});
const checkoutSessionsCreateMock = vi.fn().mockResolvedValue({ url: "https://checkout.stripe.example/session" });
const checkoutSessionsListMock = vi.fn().mockResolvedValue({ data: [] as Array<{ id: string }> });
const checkoutSessionsExpireMock = vi.fn().mockResolvedValue({});
const subscriptionsListMock = vi.fn().mockResolvedValue({ data: [] as Array<{ status: string }> });
const customersCreateMock = vi.fn().mockResolvedValue({ id: "cus_new" });
const createStripeClientMock = vi.fn(() => ({
  billingPortal: { sessions: { create: billingPortalSessionsCreateMock } },
  customers: { retrieve: customersRetrieveMock, create: customersCreateMock },
  invoices: { list: invoicesListMock },
  subscriptions: { retrieve: subscriptionsRetrieveMock, update: subscriptionsUpdateMock, list: subscriptionsListMock },
  checkout: { sessions: { create: checkoutSessionsCreateMock, list: checkoutSessionsListMock, expire: checkoutSessionsExpireMock } },
}));
const resolvePlanPriceIdsMock = vi.fn().mockReturnValue({ standard: "price_standard" });
const listConnectedAccountIdsMock = vi.fn().mockResolvedValue(["acct-1"]);
const getValidAccessTokenMock = vi.fn().mockResolvedValue("token");
const createInventoryLocationMock = vi.fn().mockResolvedValue(undefined);
const listInventoryLocationsMock = vi.fn().mockResolvedValue([]);
const getApplicationAccessTokenMock = vi.fn().mockResolvedValue("app-token");
const suggestCategoriesMock = vi.fn().mockResolvedValue([{ ebayCategoryId: "10364", label: "Bracelets" }]);
const optInToBusinessPoliciesMock = vi.fn().mockResolvedValue(undefined);
const createFulfillmentPolicyMock = vi.fn().mockResolvedValue("fp-1");
const createPaymentPolicyMock = vi.fn().mockResolvedValue("pp-1");
const createReturnPolicyMock = vi.fn().mockResolvedValue("rp-1");
const sellerPolicies = {
  fulfillment: [{ id: "f-ems", name: "EMS", handlingDays: 3, services: [{ international: false, service: "x", free: false, cost: { value: "15.0", currency: "USD" } }] }],
  payment: [{ id: "p-1", name: "Pay", immediatePay: true }],
  return: [{ id: "r-30", name: "30 days", accepted: true, periodDays: 30, buyerPaysReturn: true }],
};
const listBusinessPoliciesMock = vi.fn().mockResolvedValue(sellerPolicies);
const createNotificationDestinationMock = vi.fn().mockResolvedValue({ destinationId: "dest-1" });
const createNotificationSubscriptionMock = vi.fn().mockResolvedValue({ subscriptionId: "sub-1" });
const updateNotificationConfigMock = vi.fn().mockResolvedValue(undefined);
const subscribeToFixedPriceTransactionNotificationsMock = vi.fn().mockResolvedValue(undefined);
const listProductsMock = vi.fn().mockResolvedValue({ items: [], nextCursor: undefined });
const getRequiredItemAspectsMock = vi.fn().mockResolvedValue([]);
const getAuthorizationUrlMock = vi.fn().mockReturnValue("https://ebay.example/oauth?state=signed-state");
const hasShippingFulfillmentMock = vi.fn().mockResolvedValue(false);
const createShippingFulfillmentMock = vi.fn().mockResolvedValue(undefined);
const getListingSnapshotMock = vi.fn();
const listActiveSiteListingsMock = vi.fn();
const getOrderShipToMock = vi.fn();
const getOrdersToShipMock = vi.fn();
const createEbayAdapterMock = vi.fn((..._args: unknown[]) => ({
  createInventoryLocation: createInventoryLocationMock,
  listInventoryLocations: listInventoryLocationsMock,
  getAuthorizationUrl: getAuthorizationUrlMock,
  getApplicationAccessToken: getApplicationAccessTokenMock,
  suggestCategories: suggestCategoriesMock,
  optInToBusinessPolicies: optInToBusinessPoliciesMock,
  createFulfillmentPolicy: createFulfillmentPolicyMock,
  createPaymentPolicy: createPaymentPolicyMock,
  createReturnPolicy: createReturnPolicyMock,
  listBusinessPolicies: listBusinessPoliciesMock,
  createNotificationDestination: createNotificationDestinationMock,
  createNotificationSubscription: createNotificationSubscriptionMock,
  updateNotificationConfig: updateNotificationConfigMock,
  subscribeToFixedPriceTransactionNotifications: subscribeToFixedPriceTransactionNotificationsMock,
  listProducts: listProductsMock,
  getRequiredItemAspects: getRequiredItemAspectsMock,
  createShippingFulfillment: createShippingFulfillmentMock,
  hasShippingFulfillment: hasShippingFulfillmentMock,
  getListingSnapshot: getListingSnapshotMock,
  listActiveSiteListings: listActiveSiteListingsMock,
  getOrderShipTo: getOrderShipToMock,
  getOrdersToShip: getOrdersToShipMock,
}));

const getAuthorizationUrlShopifyMock = vi.fn().mockReturnValue("https://my-store.myshopify.com/oauth?state=signed-state");
const createShopifyAdapterMock = vi.fn((..._args: unknown[]) => ({
  getAuthorizationUrl: getAuthorizationUrlShopifyMock,
}));
const normalizeShopDomainMock = vi.fn((raw: string) => {
  const stripped = raw.trim().toLowerCase().replace(/\.myshopify\.com$/, "");
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(stripped)) throw new Error(`Invalid Shopify shop domain: ${raw}`);
  return stripped;
});

const saveEbayBuyerShippingMock = vi.fn(async (..._args: unknown[]) => true);
const getProfitPolicyMock = vi.fn().mockResolvedValue(null);
const setProfitPolicyMock = vi.fn().mockResolvedValue(undefined);
const getFxQuoteMock = vi.fn().mockResolvedValue(null);
const fetchFxRateMock = vi.fn().mockResolvedValue({ fxRateUsdPerJpy: 0.0067, source: "test", fetchedAt: new Date() });
const isEmailReadyMock = vi.fn(() => false);
const signStateMock = vi.fn().mockReturnValue("signed-state");
const signWebhookDestinationTokenMock = vi.fn().mockReturnValue("webhook-token");
const requireEnvMock = vi.fn().mockReturnValue("https://api.example/oauth/base/callback");
const deleteOAuthConnectionsForTenantMock = vi.fn().mockResolvedValue([]);
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const sendEmailMock = vi.fn().mockResolvedValue(undefined);
const resolveProductSyncErrorsMock = vi.fn().mockResolvedValue(1);
const checkConditionMock = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "ok", send: _args[3] }));
const addProductPhotoMock = vi.fn();
const productPhotoSlotsMock = vi.fn();
vi.mock("./product-photo-add.js", () => ({
  addProductPhoto: (...args: unknown[]) => addProductPhotoMock(...args),
  productPhotoSlots: (...args: unknown[]) => productPhotoSlotsMock(...args),
  ebayPhotoFailure: () => "",
}));
vi.mock("@ai-ec/lambda-shared", async (importOriginal) => ({
  // Photo path rules are the real ones: they are what keeps one shop off another's photos.
  ...(({ ownsPhotoPath, newPhotoPath, photoPathPrefix }) => ({ ownsPhotoPath, newPhotoPath, photoPathPrefix }))(
    await importOriginal<typeof import("@ai-ec/lambda-shared")>(),
  ),
  baseQuotaScope: (shopId: string) => `base:${shopId}`,
  checkBaseItemForEbay: async () => "ok",
  checkConditionForCategory: (...args: unknown[]) => checkConditionMock(...args),
  BASE_ITEM_HOLD_MESSAGES: { variations: "種類がある商品" },
  hasSubrequestBudget: () => true,
  resolveOutdatedPhotoErrors: vi.fn(async () => 0),
  runWithApiQuota: async (_db: unknown, _scope: string, fn: () => Promise<unknown>) => ({ ran: true, value: await fn() }),
  supabasePhotoStorage: () => ({ signedReadUrls: signedReadUrlsMock }),
  supabasePhotoCopies: () => ({}),
  admitAiProcessing: (...args: unknown[]) => admitAiProcessingMock(...args),
  releaseAiProcessing: (...args: unknown[]) => releaseAiProcessingMock(...args),
  settleAiCalls: (...args: unknown[]) => settleAiCallsMock(...args),
  aiRefusalMessage: (reason: string) => `refused: ${reason}`,
  aiCapacityMessage: (retryAt: Date) => `wait until ${retryAt.toISOString()}`,
  createPlatformAiClient: (...args: unknown[]) => createPlatformAiClientMock(...args),
  getDb: () => getDbMock(),
  getQueueUrls: () => getQueueUrlsMock(),
  enqueue: (...args: unknown[]) => enqueueMock(...args),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  resolveProductSyncErrors: (...args: unknown[]) => resolveProductSyncErrorsMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  sendEmail: (...args: unknown[]) => sendEmailMock(...args),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  // Same rule as the real one (tested in lambda-shared): either credentials form counts.
  hasAppCredentials: (channel: string, env: Record<string, string | undefined>, requiredField?: string) => {
    const prefix = `${channel.toUpperCase()}_APP_`;
    if (requiredField === "clientId" && !env[`${prefix}CREDENTIALS`]?.trim()) return !!env[`${prefix}CLIENT_ID`]?.trim();
    return Object.entries(env).some(([name, value]) => name.startsWith(prefix) && !!value?.trim());
  },
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
  createEbayAdapter: (...args: unknown[]) => createEbayAdapterMock(...args),
  createShopifyAdapter: (...args: unknown[]) => createShopifyAdapterMock(...args),
  normalizeShopDomain: (...args: [string]) => normalizeShopDomainMock(...args),
  fetchFxRate: (...args: unknown[]) => fetchFxRateMock(...args),
  getFxQuote: (...args: unknown[]) => getFxQuoteMock(...args),
  isEmailReady: () => isEmailReadyMock(),
  signState: (...args: unknown[]) => signStateMock(...args),
  signWebhookDestinationToken: (...args: unknown[]) => signWebhookDestinationTokenMock(...args),
  requireCloudFrontOrigin: (event: unknown) => requireCloudFrontOriginMock(event),
  emitSecurityDenialMetric: vi.fn(),
  requireEnv: (...args: unknown[]) => requireEnvMock(...args),
  createStripeClient: () => createStripeClientMock(),
  deleteOAuthConnectionsForTenant: (...args: unknown[]) => deleteOAuthConnectionsForTenantMock(...args),
  resolvePlanPriceIds: (...args: unknown[]) => resolvePlanPriceIdsMock(...args),
  verifyBearerToken: (...args: [string?]) => verifyBearerTokenMock(...args),
  deleteTenantUser: (...args: unknown[]) => deleteTenantUserMock(...args),
  createTenantUser: (...args: unknown[]) => createTenantUserMock(...args),
  UserAlreadyExistsError: UserAlreadyExistsErrorFake,
}));

const { handler, checkoutTrialData, missingChannelConfig } = await import("./handler.js");

/** The handler always returns the {statusCode, body} shape; narrow away the union for tests. */
async function callHandler(event: APIGatewayProxyEventV2) {
  return (await handler(event)) as { statusCode: number; body?: string };
}

/** A drizzle-style query chain that resolves to `result` no matter which methods are chained. */
function chain(result: unknown) {
  const self: Record<string, unknown> = {
    from: () => self,
    leftJoin: () => self,
    where: () => self,
    orderBy: () => self,
    limit: () => self,
    offset: () => self,
    groupBy: () => self,
    then: (resolve: (v: unknown) => void) => resolve(result),
  };
  return self;
}

function createFakeDb(selectResults: unknown[]) {
  let i = 0;
  return {
    select: () => chain(selectResults[i++]),
    // Same sequential slot counter as select() -- GET /admin/drafts calls selectDistinctOn
    // interleaved with plain select() calls, and both consume this same ordered list.
    selectDistinctOn: () => chain(selectResults[i++]),
    // .where() resolves to undefined when simply awaited (the vast majority of existing
    // update() call sites), but also exposes .returning() -- consumed by the handful of newer
    // routes (e.g. PATCH /admin/tenant) that need the updated row back -- drawing from this
    // same shared sequential slot list as select()/selectDistinctOn() above.
    update: vi.fn(() => ({
      set: () => ({
        where: () => ({
          returning: async () => selectResults[i++],
          then: (resolve: (v: unknown) => void) => resolve(undefined),
        }),
      }),
    })),
    insert: vi.fn(() => ({ values: async () => undefined })),
    delete: vi.fn(() => ({ where: async () => undefined })),
  };
}

const OLD_DRAFT = "00000000-0000-4000-8000-0000000000d1";
const TENANT_A = "tenant-a";

function makeEvent(
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: unknown,
  claims: Record<string, string> = { email: "admin@example.com", "custom:tenant_id": TENANT_A },
): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    rawPath: path,
    rawQueryString: "",
    queryStringParameters: query,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    headers: { authorization: `Bearer ${JSON.stringify(claims)}` },
    requestContext: {
      http: { method, path, protocol: "HTTP/1.1", sourceIp: "0.0.0.0", userAgent: "test" },
    },
  } as unknown as APIGatewayProxyEventV2;
}

describe("admin-api handler", () => {
  beforeEach(() => {
    getServiceStateMock.mockReset().mockResolvedValue(SERVICE_NORMAL);
    getScalingPolicyMock.mockReset();
    setScalingPolicyMock.mockReset();
    getScalingHistoryMock.mockReset().mockResolvedValue([]);
    enqueueMock.mockClear();
    recordAuditLogMock.mockClear();
    editProductMock.mockReset();
    retryProductChangeMock.mockReset();
    setMerchantAspectsMock.mockClear();
    finalizeOrderProfitMock.mockClear();
    findStaleProductsMock.mockClear();
    getInventoryBreakdownMock.mockClear();
    getLiveOrderProfitMock.mockClear();
    getSnsContentMock.mockClear();
    listOrdersForProductMock.mockClear();
    markSnsStatusMock.mockClear();
    transitionOrderStatusMock.mockReset();
    upsertSnsScriptMock.mockClear();
    computeChannelSyncStateMock.mockClear();
    getLatestSyncedAtMock.mockClear().mockResolvedValue(null);
    generateSnsScriptMock.mockClear();
    suggestStaleProductImprovementMock.mockClear();
    countProductsMock.mockClear().mockResolvedValue(0);
    countProductsByStatusMock.mockClear().mockResolvedValue(0);
    countChannelListingsByStatusMock.mockClear().mockResolvedValue(0);
    getMonthlyAiGenerationCountMock.mockClear().mockResolvedValue(0);
    getMonthlyEbaySyncCountMock.mockClear().mockResolvedValue(0);
    listTenantsOpsSummaryMock.mockClear().mockResolvedValue([]);
    deletePendingTenantMock.mockClear().mockResolvedValue(undefined);
    deleteTenantUserMock.mockClear().mockResolvedValue(undefined);
    getTenantMarginHistoryMock.mockClear().mockResolvedValue({ avgMarkupRatio: null, sampleSize: 0 });
    markEbayTrackingSyncedMock.mockClear();
    insertSyncJobMock.mockClear().mockResolvedValue({ id: "job-1", attempts: 0 });
    markSyncJobCompletedMock.mockClear();
    markSyncJobFailedMock.mockClear();
    recordSyncErrorMock.mockClear();
    createShippingFulfillmentMock.mockClear().mockResolvedValue(undefined);
    sendEmailMock.mockClear().mockResolvedValue(undefined);
    delete process.env.OPERATOR_EMAIL;
    admitAiProcessingMock.mockClear().mockResolvedValue({ ok: true, reservation: AI_RESERVATION });
    releaseAiProcessingMock.mockClear();
    settleAiCallsMock.mockClear();
    getAiUsageMock.mockClear().mockResolvedValue({ monthCount: 0, dayCount: 0, monthCostMilliJpy: 0 });
    requireCloudFrontOriginMock.mockReturnValue(null);
  });

  it("rejects any request requireCloudFrontOrigin flags, before doing anything else (touching the DB, routing, etc.)", async () => {
    requireCloudFrontOriginMock.mockReturnValue({ statusCode: 403, body: "Direct access to this API is not permitted" });

    const res = await callHandler(makeEvent("GET", "/admin/products"));

    expect(res.statusCode).toBe(403);
  });

  it("GET /admin/products returns the product list", async () => {
    fakeDb = createFakeDb([[{ id: "p1" }, { id: "p2" }]]);
    const res = await callHandler(makeEvent("GET", "/admin/products"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ products: [{ id: "p1" }, { id: "p2" }] });
  });

  describe("GET /admin/products/list", () => {
    it("view=catalog answers from the one-statement catalog query with the filters passed through, and skips the 在庫監視 aggregates", async () => {
      const page = { products: [{ id: "p1", sku: "S1" }], total: 1, kpi: { total: 1, published: 0, draft: 0, soldOut: 0, needsAttention: 0 } };
      listCatalogProductsMock.mockReset();
      listCatalogProductsMock.mockResolvedValueOnce(page);
      fakeDb = createFakeDb([]);
      const res = await callHandler(
        makeEvent("GET", "/admin/products/list", { view: "catalog", limit: "500", offset: "20", q: " ring ", status: "sold_out", channel: "base", syncStatus: "error", baseStatus: "hidden", tab: "base_only" }),
      );
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual(page);
      expect(listCatalogProductsMock).toHaveBeenCalledWith(expect.anything(), expect.any(String), {
        limit: 100,
        offset: 20,
        q: "ring",
        status: "sold_out",
        sourceChannel: "base",
        ebaySyncStatus: "error",
        baseState: "hidden",
        view: "base_only",
      });
      expect(getInventoryBreakdownMock).not.toHaveBeenCalled();
    });

    it("view=catalog leaves out filters that are not valid values", async () => {
      listCatalogProductsMock.mockReset();
      listCatalogProductsMock.mockResolvedValueOnce({ products: [], total: 0, kpi: { total: 0, published: 0, draft: 0, soldOut: 0, needsAttention: 0 } });
      fakeDb = createFakeDb([]);
      const res = await callHandler(makeEvent("GET", "/admin/products/list", { view: "catalog", status: "bogus", channel: "x", syncStatus: "nope", baseStatus: "visible", tab: "all" }));
      expect(res.statusCode).toBe(200);
      expect(listCatalogProductsMock).toHaveBeenCalledWith(expect.anything(), expect.any(String), {
        limit: 10,
        offset: 0,
        q: undefined,
        status: undefined,
        sourceChannel: undefined,
        ebaySyncStatus: undefined,
      });
    });

    const emptyCatalog = () => ({ products: [], total: 0, kpi: { total: 0, published: 0, draft: 0, soldOut: 0, needsAttention: 0 } });
    const catalogRow = (over: Record<string, unknown>) => ({
      id: "p1",
      sku: "SKU-1",
      title: "T1",
      sourceChannel: "base",
      status: "active",
      images: [],
      priceJpy: 1000,
      costJpy: 500,
      ebayListingStatus: null,
      ebayListingError: null,
      inventory: null,
      safetyStockBuffer: 0,
      lastSyncedAt: null,
      aiDraftCount: 0,
      updatedAt: "2024-04-30T13:47:00.000Z",
      ...over,
    });

    it("is not swallowed by the /admin/products/{id} route (the literal path segment 'list' must not be treated as a product id)", async () => {
      listCatalogProductsMock.mockReset();
      listCatalogProductsMock.mockResolvedValueOnce(emptyCatalog());
      fakeDb = createFakeDb([[], [], [], []]);
      const res = await callHandler(makeEvent("GET", "/admin/products/list"));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed).toHaveProperty("products");
      expect(parsed).toHaveProperty("kpi");
    });

    it("answers rows, total and KPIs from the one-statement catalog query, adding each row's diff status", async () => {
      listCatalogProductsMock.mockReset();
      const row = catalogRow({
        sku: "SKU-TP-002",
        title: "スウェットパーカー",
        ebayListingStatus: "published",
        inventory: { productId: "p1", onHand: 120, reserved: 0, available: 120, safetyBuffer: 10, sellableByChannel: {} },
        safetyStockBuffer: 10,
        aiDraftCount: 3,
      });
      listCatalogProductsMock.mockResolvedValueOnce({
        products: [row],
        total: 1245,
        kpi: { total: 1245, published: 892, draft: 176, soldOut: 98, needsAttention: 79 },
      });
      fakeDb = createFakeDb([[], [], [], []]); // drift, double sale, safety stock, trend

      const res = await callHandler(makeEvent("GET", "/admin/products/list", { limit: "10", offset: "0" }));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed.products).toEqual([{ ...row, diffStatus: { code: "normal", diff: 0 } }]);
      expect(parsed.total).toBe(1245);
      expect(parsed.kpi).toEqual({ total: 1245, published: 892, draft: 176, soldOut: 98, needsAttention: 79 });
      expect(getInventoryBreakdownMock).not.toHaveBeenCalled();
    });

    it("clamps limit to at most 100 and offset to at least 0, and passes the filters through", async () => {
      listCatalogProductsMock.mockReset();
      listCatalogProductsMock.mockResolvedValueOnce(emptyCatalog());
      fakeDb = createFakeDb([[], [], [], []]);
      const res = await callHandler(makeEvent("GET", "/admin/products/list", { limit: "99999", offset: "-5", syncStatus: "error", status: "active" }));
      expect(res.statusCode).toBe(200);
      expect(listCatalogProductsMock).toHaveBeenCalledWith(expect.anything(), expect.any(String), {
        limit: 100,
        offset: 0,
        q: undefined,
        status: "active",
        sourceChannel: undefined,
        ebaySyncStatus: "error",
        productIds: undefined,
        soldOutOnly: false,
      });
    });

    it("narrows to the flagged products for diffStatus filters (none flagged matches nothing)", async () => {
      listCatalogProductsMock.mockReset();
      listCatalogProductsMock.mockResolvedValue(emptyCatalog());
      fakeDb = createFakeDb([
        [{ productId: "p1", channel: "ebay", payload: { liveQuantity: 8, expectedQuantity: 3 } }],
        [{ productId: "p2", channel: "base" }],
        [],
        [],
      ]);
      await callHandler(makeEvent("GET", "/admin/products/list", { diffStatus: "attention" }));
      expect(listCatalogProductsMock.mock.calls[0]![2]).toMatchObject({ productIds: ["p1"], soldOutOnly: false });

      fakeDb = createFakeDb([[], [{ productId: "p2", channel: "base" }], [], []]);
      await callHandler(makeEvent("GET", "/admin/products/list", { diffStatus: "possible_double_sale" }));
      expect(listCatalogProductsMock.mock.calls[1]![2]).toMatchObject({ productIds: ["p2"] });

      fakeDb = createFakeDb([[], [], [], []]);
      await callHandler(makeEvent("GET", "/admin/products/list", { diffStatus: "attention" }));
      expect(listCatalogProductsMock.mock.calls[2]![2]).toMatchObject({ productIds: [] });

      fakeDb = createFakeDb([[], [], [], []]);
      await callHandler(makeEvent("GET", "/admin/products/list", { diffStatus: "sold_out" }));
      expect(listCatalogProductsMock.mock.calls[3]![2]).toMatchObject({ productIds: undefined, soldOutOnly: true });
      listCatalogProductsMock.mockReset();
    });

    it("classifies a product's diff status from unresolved sync_errors and computes catalog-wide inventory health aggregates", async () => {
      listCatalogProductsMock.mockReset();
      listCatalogProductsMock.mockResolvedValueOnce({
        products: [catalogRow({ id: "p1", ebayListingStatus: "published" }), catalogRow({ id: "p2", sku: "SKU-2", title: "T2" })],
        total: 2,
        kpi: { total: 2, published: 1, draft: 0, soldOut: 0, needsAttention: 0 },
      });
      fakeDb = createFakeDb([
        [{ productId: "p1", channel: "ebay", payload: { liveQuantity: 8, expectedQuantity: 3 } }], // unresolvedDrift (diff=5 -> attention)
        [{ productId: "p2", channel: "base" }], // unresolvedDoubleSale
        [{ sourceChannel: "base", count: 4 }], // safetyStockBySourceChannel -- applies to ebay (non-source channel)
        [], // trendRows
      ]);

      const res = await callHandler(makeEvent("GET", "/admin/products/list"));
      const parsed = JSON.parse(res.body!);
      const byId = Object.fromEntries(parsed.products.map((p: { id: string }) => [p.id, p]));
      expect(byId.p1.diffStatus).toEqual({ code: "attention", diff: 5 });
      expect(byId.p2.diffStatus).toEqual({ code: "possible_double_sale", diff: null });
      expect(parsed.inventoryKpi).toMatchObject({
        monitored: 2,
        diffCount: 2, // p1 (drift) + p2 (double-sale), distinct products
        possibleDoubleSaleCount: 1,
        reconstructPendingCount: 1,
        safetyStockAppliedCount: 4,
      });
      expect(parsed.inventoryHealthByChannel.ebay.possibleDoubleSale).toBe(0); // p2's double-sale error was recorded on channel "base"
      expect(parsed.inventoryHealthByChannel.base.possibleDoubleSale).toBe(1);
      expect(parsed.inventoryHealthByChannel.central.drift).toBe(1);
      expect(parsed.inventoryHealthByChannel.central.total).toBe(2);
      expect(parsed.inventoryTrend).toHaveLength(7);
    });
  });

  describe("GET /admin/drafts", () => {
    const createdAt = new Date("2024-04-30T14:25:00.000Z");
    const row = {
      draft: {
        id: "d1",
        categoryCandidates: [{ ebayCategoryId: "1", label: "Home & Garden > Kitchen" }],
        confidenceFlags: { brand: "confirmed", material: "confirmed", size: "uncertain", authenticity: "unknown", condition: "confirmed" },
        needsHumanReview: true,
        sourceContentHash: "hash-A",
        sourcePriceJpy: null,
        generationSource: null,
        createdAt,
      },
      product: { id: "p1", title: "スタッキングマグカップ", sku: "MUG-GR-001", images: ["a", "b"], contentHash: "hash-A", descriptionJa: "", priceJpy: 100 },
    };

    it("answers an empty queue", async () => {
      fakeDb = createFakeDb([[{ count: 0 }]]);
      listReviewDraftsMock.mockResolvedValueOnce({ total: 0, rows: [] });
      const res = await callHandler(makeEvent("GET", "/admin/drafts"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ drafts: [], total: 0, kpi: { reviewPending: 0, publishedToday: 0 } });
    });

    it("gives each product with its text's own score, one photo, and the figures of the whole shop", async () => {
      fakeDb = createFakeDb([[{ count: 8 }]]);
      countProductsByStatusMock.mockResolvedValueOnce(301);
      const changed = { ...row, draft: { ...row.draft, id: "d2", categoryCandidates: [], sourceContentHash: "hash-OLD" } };
      listReviewDraftsMock.mockResolvedValueOnce({ total: 250, rows: [row, changed] });
      const parsed = JSON.parse((await callHandler(makeEvent("GET", "/admin/drafts"))).body!);
      expect(parsed.drafts[0]).toMatchObject({
        id: "d1",
        productId: "p1",
        title: "スタッキングマグカップ",
        sku: "MUG-GR-001",
        images: ["a"],
        categoryLabel: "Home & Garden > Kitchen",
        confidenceScore: 60,
        needsHumanReview: true,
        sourceMismatch: false,
        generationSource: "ai",
      });
      expect(parsed.drafts[1]).toMatchObject({ id: "d2", categoryLabel: null, sourceMismatch: true });
      expect(parsed).toMatchObject({ total: 250, kpi: { reviewPending: 301, publishedToday: 8 } });
    });

    it("hands the filters to the database, the last day to its end in Japan", async () => {
      fakeDb = createFakeDb([[{ count: 0 }]]);
      listReviewDraftsMock.mockClear().mockResolvedValueOnce({ total: 0, rows: [] });
      await callHandler(makeEvent("GET", "/admin/drafts", { status: "needs_review", sort: "created_asc", from: "2027-01-01", to: "2027-01-01", q: "本" }));
      expect(listReviewDraftsMock.mock.calls[0]!.slice(1)).toEqual([
        TENANT_A,
        { needsReviewOnly: true, oldestFirst: true, from: new Date("2026-12-31T15:00:00Z"), before: new Date("2027-01-01T15:00:00Z"), q: "本" },
      ]);
    });
  });

  describe("GET /admin/sync/connections", () => {
    it("reports disconnected channels with no expiry/last-synced when nothing has ever connected", async () => {
      fakeDb = createFakeDb([[], [], []]); // base, ebay, shopify oauthConnections selects
      computeChannelSyncStateMock.mockImplementation((..._args: unknown[]) => Promise.resolve({ channel: "base", state: "HEALTHY", reasons: [] }));
      getLatestSyncedAtMock.mockResolvedValue(null);

      onEbayNowMock.mockResolvedValueOnce({ base: 2, ebay: 3 });
      const res = await callHandler(makeEvent("GET", "/admin/sync/connections"));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed.onEbay).toEqual({ base: 2, ebay: 3 });
      expect(onEbayNowMock).toHaveBeenLastCalledWith(fakeDb, TENANT_A);
      expect(parsed.base).toEqual({ connected: false, externalAccountId: null, expiresAt: null, lastSyncedAt: null, state: "HEALTHY", reasons: [] });
      expect(parsed.ebay).toEqual({ connected: false, externalAccountId: null, expiresAt: null, lastSyncedAt: null, state: "HEALTHY", reasons: [] });
      expect(parsed.shopify).toEqual({ connected: false, externalAccountId: null, expiresAt: null, lastSyncedAt: null, state: "HEALTHY", reasons: [] });
    });

    it("reports token expiry, last-synced time, and derived state per channel for a connected account", async () => {
      const expiresAt = new Date("2024-06-28T14:32:00.000Z");
      const lastSynced = new Date("2024-04-30T14:25:00.000Z");
      fakeDb = createFakeDb([
        [{ externalAccountId: "acct-base", expiresAt }], // base
        [], // ebay -- not connected
        [], // shopify -- not connected
      ]);
      // Argument-driven rather than call-order-driven, since every channel is looked up
      // concurrently via Promise.all -- this stays correct regardless of microtask ordering.
      computeChannelSyncStateMock.mockImplementation((_db: unknown, _tenantId: unknown, channel: string) =>
        Promise.resolve(channel === "base" ? { channel, state: "DEGRADED", reasons: ["low confidence"] } : { channel, state: "HEALTHY", reasons: [] }),
      );
      getLatestSyncedAtMock.mockImplementation((_db: unknown, _tenantId: unknown, channel: string) =>
        Promise.resolve(channel === "base" ? lastSynced : null),
      );

      const res = await callHandler(makeEvent("GET", "/admin/sync/connections"));
      const parsed = JSON.parse(res.body!);
      expect(parsed.base).toEqual({
        connected: true,
        externalAccountId: "acct-base",
        expiresAt: expiresAt.toISOString(),
        lastSyncedAt: lastSynced.toISOString(),
        state: "DEGRADED",
        reasons: ["low confidence"],
      });
      expect(parsed.ebay).toEqual({ connected: false, externalAccountId: null, expiresAt: null, lastSyncedAt: null, state: "HEALTHY", reasons: [] });
      expect(parsed.shopify).toEqual({ connected: false, externalAccountId: null, expiresAt: null, lastSyncedAt: null, state: "HEALTHY", reasons: [] });
    });
  });

  describe("GET /admin/sync/jobs", () => {
    it("narrows the rows to one status, and leaves the counts of all", async () => {
      const counts = { all: 230, pending: 0, completed: 229, failed: 1 };
      listSyncJobsMock.mockResolvedValue({ jobs: [{ id: "j1", status: "completed" }, { id: "j2", status: "failed" }], counts });
      expect(JSON.parse((await callHandler(makeEvent("GET", "/admin/sync/jobs"))).body!)).toEqual({ jobs: [{ id: "j1", status: "completed" }, { id: "j2", status: "failed" }], counts });
      expect(JSON.parse((await callHandler(makeEvent("GET", "/admin/sync/jobs", { status: "failed" }))).body!)).toEqual({ jobs: [{ id: "j2", status: "failed" }], counts });
    });
  });

  describe("POST /admin/sync/jobs/{id}/retry", () => {
    it("returns 404 when the job doesn't exist", async () => {
      fakeDb = createFakeDb([[]]);
      const res = await callHandler(makeEvent("POST", "/admin/sync/jobs/j1/retry"));
      expect(res.statusCode).toBe(404);
    });

    it("returns 400 when the job isn't currently failed", async () => {
      fakeDb = createFakeDb([[{ id: "j1", status: "pending" }]]);
      const res = await callHandler(makeEvent("POST", "/admin/sync/jobs/j1/retry"));
      expect(res.statusCode).toBe(400);
    });

    it("resets a failed job to pending and records an audit log entry", async () => {
      fakeDb = createFakeDb([[{ id: "j1", type: "ebay_update", status: "failed" }]]);
      const res = await callHandler(makeEvent("POST", "/admin/sync/jobs/j1/retry"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ status: "pending" });
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ actor: "admin@example.com", action: "sync_job_retried", entityType: "sync_job", entityId: "j1" }),
      );
    });
  });

  describe("a retried job reaches the worker that can do it", () => {
    const notice = { id: "j1", status: "failed", type: "channel_inventory_push", productId: "p1", payload: { soldChannel: "base", otherChannel: "ebay", soldOut: true, tenantId: "victim-tenant" } };
    const again = { type: "channel_inventory_push", tenantId: TENANT_A, productId: "p1", jobId: "j1", soldChannel: "base", otherChannel: "ebay", soldOut: true };
    beforeEach(() => enqueueMock.mockClear());

    it("a stock notice goes out from either screen, with the record it belongs to", async () => {
      fakeDb = createFakeDb([[notice]]);
      expect((await callHandler(makeEvent("POST", "/admin/sync/jobs/j1/retry"))).statusCode).toBe(200);
      fakeDb = createFakeDb([[{ id: "e1", jobId: "j1" }], [notice]]);
      expect((await callHandler(makeEvent("POST", "/admin/sync-errors/e1/retry"))).statusCode).toBe(202);
      expect(enqueueMock.mock.calls.map((c) => c.slice(0, 2))).toEqual([["inventory-sync-url", again], ["inventory-sync-url", again]]);
    });

    it("a tracking number and Shopify work go to their own workers", async () => {
      fakeDb = createFakeDb([[{ id: "j2", status: "failed", type: "ebay_tracking_upload", productId: "p1", payload: { orderId: "o1" } }]]);
      await callHandler(makeEvent("POST", "/admin/sync/jobs/bulk-retry", {}, { ids: ["j2"] }));
      fakeDb = createFakeDb([[{ id: "e1", jobId: "j3" }], [{ id: "j3", type: "shopify_update", productId: "p1", payload: {} }]]);
      await callHandler(makeEvent("POST", "/admin/sync-errors/e1/retry"));
      expect(enqueueMock.mock.calls.map((c) => c[0])).toEqual(["ebay-sync-url", "shopify-sync-url"]);
    });

    it("what the 15-minute check sends by itself is not sent twice", async () => {
      fakeDb = createFakeDb([[{ id: "j4", status: "failed", type: "ai_generate", productId: "p1", payload: {} }]]);
      expect((await callHandler(makeEvent("POST", "/admin/sync/jobs/j4/retry"))).statusCode).toBe(200);
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it("an unknown kind of work keeps its error on the list", async () => {
      closeSyncErrorMock.mockClear();
      fakeDb = createFakeDb([[{ id: "e1", jobId: "j5" }], [{ id: "j5", type: "something_new", productId: "p1", payload: {} }]]);
      expect((await callHandler(makeEvent("POST", "/admin/sync-errors/e1/retry"))).statusCode).toBe(400);
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(closeSyncErrorMock).not.toHaveBeenCalled();
    });
  });

  describe("POST /admin/sync/jobs/bulk-retry", () => {
    it("returns 400 when ids is missing or empty", async () => {
      const res = await callHandler(makeEvent("POST", "/admin/sync/jobs/bulk-retry", {}, { ids: [] }));
      expect(res.statusCode).toBe(400);
    });

    it("retries only the (already-failed) jobs the query matched, one audit log entry each", async () => {
      fakeDb = createFakeDb([
        [
          { id: "j1", type: "ai_generate", status: "failed" },
          { id: "j2", type: "ebay_update", status: "failed" },
        ],
      ]);
      const res = await callHandler(makeEvent("POST", "/admin/sync/jobs/bulk-retry", {}, { ids: ["j1", "j2", "j3"] }));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ retried: 2 });
      expect(recordAuditLogMock).toHaveBeenCalledTimes(2);
    });
  });

  it("GET /admin/products/{id} returns 404 when the product doesn't exist", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("GET", "/admin/products/missing-id"));
    expect(res.statusCode).toBe(404);
  });

  it("GET /admin/products/{id} returns product + listings + inventory + null draft when none exists", async () => {
    fakeDb = createFakeDb([[{ id: "p1", title: "指輪", descriptionJa: "" }], [{ channel: "ebay" }], [{ quantity: 3 }], [], []]);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({
      product: { id: "p1", title: "指輪", descriptionJa: "" },
      listings: [{ channel: "ebay" }],
      inventory: { quantity: 3 },
      draft: null,
      hold: null,
      scheduledPublish: null,
      otherProductNames: [],
    });
  });

  it("GET /admin/products/{id} says when it goes to eBay, and whether what was approved still holds", async () => {
    const at = new Date("2026-12-30T12:00:00Z");
    for (const [approvedContent, changed] of [["approved-1", false], ["approved-0", true]] as const) {
      scheduledPublishesMock.mockResolvedValueOnce(new Map([["p1", { at, approvedContent }]]));
      fakeDb = createFakeDb([[{ id: "p1", title: "指輪", descriptionJa: "" }], [{ channel: "ebay" }], [{ quantity: 3 }], [], []]);
      const res = await callHandler(makeEvent("GET", "/admin/products/p1"));
      expect(JSON.parse(res.body!).scheduledPublish).toEqual({ at: at.toISOString(), changed });
    }
  });

  it("GET /admin/products/{id} says why the English draft is held, in Japanese (the first real listing)", async () => {
    fakeDb = createFakeDb([
      [{ id: "p1", title: "ストリートファイター", descriptionJa: "SEKIRO ps4" }],
      [{ channel: "base" }],
      [{ quantity: 1 }],
      [],
      [{ gaps: ["untranslated_title", "ambiguous_condition"], missingAspects: [] }],
    ]);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!).hold).toEqual({
      reasons: ["商品名に辞書にない語句があり、英訳できません", "商品の状態の記載が矛盾しています（新品と中古の両方など）"],
      missingAspects: [],
    });
    // The description names another product: the approval screens ask the seller to look.
    expect(JSON.parse(res.body!).otherProductNames).toEqual(["SEKIRO"]);
  });

  it("GET /admin/products/{id} includes the latest AI draft when one exists", async () => {
    // The draft was written at ¥3,000; BASE now says ¥3,500 and nothing else changed.
    const facts = { title: "指輪", descriptionHtml: "<p>中古</p>", images: ["https://img/1.jpg"] };
    const product = { id: "p1", ...facts, descriptionJa: facts.descriptionHtml, priceJpy: 3500, contentHash: contentHash({ ...facts, priceJpy: 3500 }) };
    // Search words are shown left out, as they are on the way to eBay.
    const section = (t: string) => `<h3>Original description (Japanese)</h3><p>${t}</p>`;
    const draft = {
      descriptionHtmlEn: section("純銀です。<br><br>Mexico / Taxco / ITALY / 古着 / ホピ / ズニ / ナバホ / 天然石 / etc"),
      id: "draft-1",
      titleEn: "Vintage Ring",
      itemSpecifics: { Brand: "Unbranded" },
      sourceContentHash: contentHash({ ...facts, priceJpy: 3000 }),
      sourcePriceJpy: 3000,
      suggestedPriceUsd: 6000,
    };
    fakeDb = createFakeDb([[product], [{ channel: "ebay" }], [{ quantity: 3 }], [draft], []]);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!).draft).toEqual({ ...draft, suggestedPriceUsd: 7000, descriptionHtmlEn: section("純銀です。"), freshness: "price_changed" });
  });

  it("lists the V14.4 review queue with each gap explained in Japanese", async () => {
    fakeDb = createFakeDb([]);
    listListingHoldsMock.mockResolvedValueOnce([
      { productId: "p1", sku: "base-1", title: "SEKIRO", live: true, gaps: ["condition_not_stated"], missingAspects: [], reason: "needs_merchant", updatedAt: new Date("2026-12-15T00:00:00Z") },
    ]);
    const res = await callHandler(makeEvent("GET", "/admin/listing-holds"));
    expect(res.statusCode).toBe(200);
    expect(listListingHoldsMock).toHaveBeenCalledWith(fakeDb, TENANT_A);
    expect(JSON.parse(res.body!).holds[0]).toMatchObject({
      sku: "base-1",
      live: true,
      gaps: ["condition_not_stated"],
      gapLabels: ["商品の状態（新品・中古など）が商品説明に書かれていません"],
      reason: "needs_merchant",
    });
  });

  it("offers eBay's own choices for each missing item specific, from the cache only", async () => {
    fakeDb = createFakeDb([]);
    listListingHoldsMock.mockResolvedValueOnce([
      {
        productId: "p1", sku: "base-1", title: "Bracelet", images: ["https://x/1.jpg", "https://x/2.jpg"], gaps: ["missing_required_aspects"], missingAspects: ["Main Stone", "Style"],
        ebayCategoryId: "900", merchantAspects: { Style: "Beaded" }, reason: "needs_merchant", updatedAt: new Date("2026-12-15T00:00:00Z"),
      },
      {
        productId: "p2", sku: "base-2", title: "Ring", gaps: ["missing_required_aspects"], missingAspects: ["Metal"],
        ebayCategoryId: "901", merchantAspects: {}, reason: "needs_merchant", updatedAt: new Date("2026-12-15T00:00:00Z"),
      },
    ]);
    readTaxonomyCacheMock.mockImplementation(async (_db: unknown, key: string) =>
      key === "aspectspec:v1:900"
        ? [
            { name: "Main Stone", required: true, selectionOnly: false, multi: false, values: ["Amethyst", "No Stone"] },
            { name: "Style", required: true, selectionOnly: true, multi: false, values: ["Beaded", "Chain"] },
          ]
        : undefined,
    );
    const res = await callHandler(makeEvent("GET", "/admin/listing-holds"));
    readTaxonomyCacheMock.mockReset();
    readTaxonomyCacheMock.mockResolvedValue(undefined);
    const [h1, h2] = JSON.parse(res.body!).holds;
    expect(h1).toMatchObject({
      image: "https://x/1.jpg",
      ebayCategoryId: "900",
      merchantAspects: { Style: "Beaded" },
      aspectOptions: [
        { name: "Main Stone", selectionOnly: false, values: ["Amethyst", "No Stone"] },
        { name: "Style", selectionOnly: true, values: ["Beaded", "Chain"] },
      ],
    });
    // Not cached: free text, never a live eBay call from the list.
    expect(h2.aspectOptions).toEqual([{ name: "Metal", selectionOnly: false, values: [] }]);
    expect(getRequiredItemAspectsMock).not.toHaveBeenCalled();
  });

  it("saves the merchant's item specifics and evaluates the held product again", async () => {
    fakeDb = createFakeDb([[{ ebayCategoryId: "900" }]]);
    readTaxonomyCacheMock.mockResolvedValueOnce([
      { name: "Style", required: true, selectionOnly: true, multi: false, values: ["Beaded", "Chain"] },
    ]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/aspects", {}, { aspects: { Style: "beaded", "Main Stone": "No Stone" } }));
    expect(res.statusCode).toBe(202);
    // Stored in eBay's own spelling.
    expect(setMerchantAspectsMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "p1", { Style: "Beaded", "Main Stone": "No Stone" });
    expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "merchant_aspects_updated", entityId: "p1" }));
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: "ai_generate", tenantId: TENANT_A, productId: "p1", retry: expect.any(String) }),
      expect.stringContaining(`${TENANT_A}:ai-generate:p1:aspects:`),
    );
  });

  it("refuses a value outside eBay's list for a selection-only item specific", async () => {
    fakeDb = createFakeDb([[{ ebayCategoryId: "900" }]]);
    readTaxonomyCacheMock.mockResolvedValueOnce([
      { name: "Style", required: true, selectionOnly: true, multi: false, values: ["Beaded", "Chain"] },
    ]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/aspects", {}, { aspects: { Style: "Cute" } }));
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body!)).toMatchObject({ error: "invalid_aspects", message: "「Style」は eBay の選択肢から選ぶ決まりです。使える言葉: Beaded、Chain" });
    expect(setMerchantAspectsMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("saves item specifics for a product that is not held without queuing anything, and 404s another tenant's", async () => {
    fakeDb = createFakeDb([[]]);
    const ok = await callHandler(makeEvent("POST", "/admin/products/p1/aspects", {}, { aspects: { Color: "Blue" } }));
    expect(ok.statusCode).toBe(200);
    expect(enqueueMock).not.toHaveBeenCalled();

    fakeDb = createFakeDb([[]]);
    setMerchantAspectsMock.mockResolvedValueOnce(null);
    const missing = await callHandler(makeEvent("POST", "/admin/products/p-other/aspects", {}, { aspects: { Color: "Blue" } }));
    expect(missing.statusCode).toBe(404);
    expect(recordAuditLogMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ entityId: "p-other" }));
  });

  it("re-evaluates a held product as a new evaluation, not a cached replay", async () => {
    fakeDb = createFakeDb([[{ id: "p1" }]]);
    const res = await callHandler(makeEvent("POST", "/admin/listing-holds/p1/retry"));
    expect(res.statusCode).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: "ai_generate", tenantId: TENANT_A, productId: "p1", retry: expect.any(String) }),
      expect.stringContaining(`${TENANT_A}:ai-generate:p1:retry:`),
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "listing_hold_retry_requested" }));
  });

  it("refuses to retry another tenant's product", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("POST", "/admin/listing-holds/p-other/retry"));
    expect(res.statusCode).toBe(404);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("approve-ebay-listing returns 404 when there is no eBay draft yet", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"));
    expect(res.statusCode).toBe(404);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("approve-ebay-listing returns 409 when already published", async () => {
    fakeDb = createFakeDb([[{ status: "published" }]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"));
    expect(res.statusCode).toBe(409);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("approve-ebay-listing enqueues ebay_publish and records an audit log entry", async () => {
    getProfitPolicyMock.mockResolvedValueOnce({ ebayFees: [] });
    fakeDb = createFakeDb([[{ status: "pending_approval" }], [{ sku: "base-1", images: [] }]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"));
    expect(res.statusCode).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith(
      "ebay-sync-url",
      { type: "ebay_publish", tenantId: TENANT_A, productId: "p1", approvedContent: "approved-1" },
      `${TENANT_A}:ebay-publish:p1`,
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ actor: "admin@example.com", action: "ebay_listing_publish_approved" }),
    );
  });

  it("approve-ebay-listing sends nothing when the English was written again after the screen showed it", async () => {
    const approve = async (draftId: unknown) => {
      fakeDb = createFakeDb([[{ status: "pending_approval" }], [{ sku: "base-1", images: [] }]]);
      return callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing", undefined, { draftId }));
    };
    const res = await approve(OLD_DRAFT);
    expect([res.statusCode, JSON.parse(res.body!).error]).toEqual([409, "draft_changed"]);
    for (const bad of [1, "", "d1", ["x"], `${OLD_DRAFT}0`]) expect((await approve(bad)).statusCode).toBe(400);
    expect(enqueueMock).not.toHaveBeenCalled();
    getProfitPolicyMock.mockResolvedValueOnce({ ebayFees: [] });
    expect((await approve("00000000-0000-4000-8000-0000000000d2")).statusCode).toBe(202);
    expect(enqueueMock).toHaveBeenCalledOnce();
  });

  it("approve-ebay-listing for a chosen time queues nothing now, and a time it cannot read is never now", async () => {
    const approve = async (publishAt: unknown) => {
      fakeDb = createFakeDb([[{ status: "pending_approval" }], [{ sku: "base-1", images: [] }]]);
      return callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing", undefined, { publishAt }));
    };
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
    getProfitPolicyMock.mockResolvedValueOnce({ ebayFees: [] });
    const res = await approve(at);
    expect([res.statusCode, JSON.parse(res.body!)]).toEqual([202, { status: "publish_scheduled", publishAt: at }]);
    expect(schedulePublishMock).toHaveBeenCalledWith(fakeDb, { type: "ebay_publish", tenantId: TENANT_A, productId: "p1", approvedContent: "approved-1" }, new Date(at));
    expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "ebay_listing_publish_scheduled", after: { publishAt: at } }));
    schedulePublishMock.mockClear();
    for (const bad of ["2026-12-30T21:00", "", new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + 15 * 86_400_000).toISOString()]) {
      expect((await approve(bad)).statusCode).toBe(400);
    }
    expect(schedulePublishMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("approving for now takes the place of a chosen time, which can also be taken back", async () => {
    getProfitPolicyMock.mockResolvedValueOnce({ ebayFees: [] });
    fakeDb = createFakeDb([[{ status: "pending_approval" }], [{ sku: "base-1", images: [] }]]);
    await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"));
    expect(cancelScheduledPublishMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "p1");
    const cancel = () => callHandler(makeEvent("POST", "/admin/products/p1/cancel-scheduled-listing"));
    expect((await cancel()).statusCode).toBe(409);
    cancelScheduledPublishMock.mockResolvedValueOnce(true);
    expect((await cancel()).statusCode).toBe(200);
  });

  it("approve-ebay-listing never sends a product at a price nobody saw", async () => {
    // Without profit settings nothing works out a price the seller is shown (decision 172).
    for (const drafts of [[], [{ suggestedPriceUsd: null }], [{ suggestedPriceUsd: 0 }]]) {
      fakeDb = createFakeDb([[{ status: "pending_approval" }], drafts, [{ sku: "base-1", images: [] }]]);
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"));
      expect([res.statusCode, JSON.parse(res.body!).error]).toEqual([409, "price_not_set"]);
      expect(JSON.parse(res.body!).message).toContain("値段が決まっていません");
    }
    expect(enqueueMock).not.toHaveBeenCalled();
    fakeDb = createFakeDb([[{ status: "pending_approval" }], [{ suggestedPriceUsd: 9_900 }], [{ sku: "base-1", images: [] }]]);
    expect((await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"))).statusCode).toBe(202);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("approve-ebay-listing accepts the listing fee that was shown, and only that", async () => {
    getProfitPolicyMock.mockResolvedValueOnce({ ebayFees: [] });
    fakeDb = createFakeDb([[{ status: "pending_approval", lastError: listingFeeHoldMessage(2000) }], [{ sku: "base-1", images: [] }]]);
    expect((await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"))).statusCode).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith("ebay-sync-url", expect.objectContaining({ type: "ebay_publish", acceptedFeeUsdCents: 2000 }), expect.any(String));
  });

  it("approve-ebay-listing does not send a product whose photos are only on eBay's Sandbox and have no BASE copy", async () => {
    getProfitPolicyMock.mockResolvedValueOnce({ ebayFees: [] });
    fakeDb = createFakeDb([
      [{ status: "pending_approval" }],
      [{ sku: "app-NL1", images: ["https://i.sandbox.ebayimg.com/images/g/a/s-l1600.jpg"] }],
      [],
    ]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"));
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body!)).toMatchObject({ error: "photos_only_on_ebay_sandbox", message: expect.stringContaining("テスト環境") });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("approve-shopify-listing returns 404 when there is no Shopify draft yet", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-shopify-listing"));
    expect(res.statusCode).toBe(404);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("approve-shopify-listing returns 409 when already published", async () => {
    fakeDb = createFakeDb([[{ status: "published" }]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-shopify-listing"));
    expect(res.statusCode).toBe(409);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("approve-shopify-listing enqueues shopify_publish and records an audit log entry", async () => {
    fakeDb = createFakeDb([[{ status: "pending_approval" }]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-shopify-listing"));
    expect(res.statusCode).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith(
      "shopify-sync-url",
      { type: "shopify_publish", tenantId: TENANT_A, productId: "p1" },
      `${TENANT_A}:shopify-publish:p1`,
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ actor: "admin@example.com", action: "shopify_listing_publish_approved" }),
    );
  });

  it("sync-errors resolve marks the tenant's own unresolved error resolved and records it", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("POST", "/admin/sync-errors/e1/resolve"));
    expect(res.statusCode).toBe(200);
    expect(closeSyncErrorMock).toHaveBeenLastCalledWith(fakeDb, TENANT_A, "e1");
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ tenantId: TENANT_A, action: "sync_error_resolved", entityType: "sync_error", entityId: "e1" }),
    );
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("sync-errors resolve returns 404 for an error that is not this tenant's, or already resolved", async () => {
    fakeDb = createFakeDb([]);
    closeSyncErrorMock.mockResolvedValueOnce(0);
    const res = await callHandler(makeEvent("POST", "/admin/sync-errors/other/resolve"));
    expect(res.statusCode).toBe(404);
    expect(recordAuditLogMock).not.toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "sync_error_resolved" }));
  });

  it("sync-errors retry returns 400 when the error has no retryable job", async () => {
    fakeDb = createFakeDb([[{ id: "e1", jobId: null }]]);
    const res = await callHandler(makeEvent("POST", "/admin/sync-errors/e1/retry"));
    expect(res.statusCode).toBe(400);
  });

  it("sync-errors retry re-enqueues the original job and marks the error resolved", async () => {
    fakeDb = createFakeDb([
      [{ id: "e1", jobId: "job-1" }],
      [{ id: "job-1", type: "ai_generate", productId: "p1", payload: { tenantId: "victim-tenant", productId: "victim-product", type: "ebay_update" } }],
    ]);
    const res = await callHandler(makeEvent("POST", "/admin/sync-errors/e1/retry"));
    expect(res.statusCode).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith(
      "ai-generate-url",
      { type: "ai_generate", tenantId: TENANT_A, productId: "p1" },
      expect.stringContaining(`${TENANT_A}:retry:e1:`),
    );
    expect(closeSyncErrorMock).toHaveBeenLastCalledWith(fakeDb, TENANT_A, "e1");
  });

  it("POST /admin/products/{id}/draft-item-specifics returns 404 when no draft exists", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-item-specifics", {}, { itemSpecifics: { Brand: "Tiffany" } }));
    expect(res.statusCode).toBe(404);
  });

  it("POST /admin/products/{id}/draft-item-specifics returns 400 without an itemSpecifics body", async () => {
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-item-specifics", {}, {}));
    expect(res.statusCode).toBe(400);
  });

  it("POST /admin/products/{id}/draft-item-specifics merges the human-provided values into the existing draft", async () => {
    fakeDb = createFakeDb([[{ id: "draft-1", itemSpecifics: { Brand: null, Type: "Bracelet" } }], [{ merchantAspects: {} }]]);
    const res = await callHandler(
      makeEvent("POST", "/admin/products/p1/draft-item-specifics", {}, { itemSpecifics: { Brand: "Tiffany" } }),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ productId: "p1", itemSpecifics: { Brand: "Tiffany", Type: "Bracelet" }, descriptionHtmlEn: "", stillInText: [] });
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ action: "ai_draft_item_specifics_corrected", entityId: "draft-1" }),
    );
  });

  describe("a detail corrected in the review screen", () => {
    const html = "<ul><li>Brand: Adorable Charms</li><li>Color: Black</li></ul>";
    const draft = { id: "draft-1", titleEn: "Black Opal Bracelet", descriptionHtmlEn: html, itemSpecifics: { Brand: "Adorable Charms", "Main Stone": "Glass", Type: "Bracelet" } };
    const save = (itemSpecifics: unknown) => callHandler(makeEvent("POST", "/admin/products/p1/draft-item-specifics", {}, { itemSpecifics }));

    it("replaces the value entered earlier, which is what publishing sends, and corrects the description's line", async () => {
      const set = vi.fn(() => ({ where: async () => undefined }));
      fakeDb = { ...createFakeDb([[draft], [{ merchantAspects: { "Main Stone": "Black Opal" } }]]), update: () => ({ set }) };
      const res = await save({ Brand: "Unbranded", "Main Stone": "No Stone", Type: "Bracelet" });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        productId: "p1",
        itemSpecifics: { Brand: "Unbranded", "Main Stone": "No Stone", Type: "Bracelet" },
        // The page shows the English that will be sent.
        descriptionHtmlEn: html.replace("Adorable Charms", "Unbranded"),
        stillInText: ["Black Opal"],
      });
      expect(setMerchantAspectsMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "p1", { Brand: "Unbranded", "Main Stone": "No Stone" });
      expect(set).toHaveBeenCalledWith({
        itemSpecifics: { Brand: "Unbranded", "Main Stone": "No Stone", Type: "Bracelet" },
        descriptionHtmlEn: html.replace("Adorable Charms", "Unbranded"),
      });
    });

    it("keeps nothing as the seller's own when nothing changed", async () => {
      setMerchantAspectsMock.mockClear();
      fakeDb = createFakeDb([[draft], [{ merchantAspects: {} }]]);
      expect(JSON.parse((await save({ ...draft.itemSpecifics })).body!).stillInText).toEqual([]);
      expect(setMerchantAspectsMock).not.toHaveBeenCalled();
    });

    it("says in Japanese why a value cannot be saved", async () => {
      setMerchantAspectsMock.mockClear();
      fakeDb = createFakeDb([[draft], [{ merchantAspects: {} }]]);
      const res = await save({ Brand: "x".repeat(200) });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!).message).toContain("Brand");
      expect(setMerchantAspectsMock).not.toHaveBeenCalled();
    });
  });

  it("POST /admin/products/{id}/draft-price returns 400 for a non-positive or non-numeric price", async () => {
    const res1 = await callHandler(makeEvent("POST", "/admin/products/p1/draft-price", {}, { suggestedPriceUsd: -5 }));
    expect(res1.statusCode).toBe(400);
    const res2 = await callHandler(makeEvent("POST", "/admin/products/p1/draft-price", {}, {}));
    expect(res2.statusCode).toBe(400);
    // 0 cents once stored, more than the column holds, and what only looks like a number.
    for (const suggestedPriceUsd of [0, 0.004, 1_000_000.01, 30_000_000, "24.99", null, [24.99]]) {
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-price", {}, { suggestedPriceUsd }));
      expect([suggestedPriceUsd, res.statusCode, JSON.parse(res.body!).error]).toEqual([suggestedPriceUsd, 400, "invalid_price"]);
    }
  });

  it("POST /admin/products/{id}/draft-price returns 404 when no draft exists", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-price", {}, { suggestedPriceUsd: 24.99 }));
    expect(res.statusCode).toBe(404);
  });

  describe("V17 product selection", () => {
    it("pins a known candidate, 404s an unknown one, rejects a non-boolean", async () => {
      fakeDb = createFakeDb([]);
      expect((await callHandler(makeEvent("POST", "/admin/product-candidates/base-1/pin", {}, { pinned: true }))).statusCode).toBe(200);
      expect((await callHandler(makeEvent("POST", "/admin/product-candidates/base-404/pin", {}, { pinned: true }))).statusCode).toBe(404);
      expect((await callHandler(makeEvent("POST", "/admin/product-candidates/base-1/pin", {}, { pinned: "yes" }))).statusCode).toBe(400);
    });

    it("refuses to un-import a product that is live elsewhere (409) and audits a successful one", async () => {
      fakeDb = createFakeDb([]);
      expect((await callHandler(makeEvent("POST", "/admin/products/live/unimport"))).statusCode).toBe(409);
      const ok = await callHandler(makeEvent("POST", "/admin/products/p9/unimport"));
      expect(ok.statusCode).toBe(200);
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "product_unimported", entityId: "p9" }));
    });
  });

  it("GET /admin/today returns the open-work summary with ISO dates", async () => {
    fakeDb = createFakeDb([[{ policy: "fp-1", location: null }]]);
    countWaitingForApprovalMock.mockResolvedValueOnce(4);
    hasListingTemplateMock.mockResolvedValueOnce(true);
    const res = await callHandler(makeEvent("GET", "/admin/today"));
    expect(res.statusCode).toBe(200);
    const out = JSON.parse(res.body!);
    expect(out.unshipped.oldest[0].placedAt).toBe("2026-12-10T00:00:00.000Z");
    expect(out).toMatchObject({ listingHolds: 2, syncErrors: 3, profitPolicySet: false, reviewPending: 4 });
    expect(countWaitingForApprovalMock).toHaveBeenCalledWith(fakeDb, expect.any(String));
    expect(out.setup).toMatchObject({ ebayPoliciesConfigured: true, ebayLocationConfigured: false, profitPolicySet: false, templatesSaved: true });
    expect(hasListingTemplateMock).toHaveBeenCalledWith(fakeDb, expect.any(String));
  });

  describe("auto-publish readiness", () => {
    it("lists what is still missing, in setup order, and points at the next step", async () => {
      fakeDb = createFakeDb([[{ policy: "fp-1", location: "loc-1", intl: null }]]);
      const res = await callHandler(makeEvent("GET", "/admin/auto-publish/readiness"));
      expect(res.statusCode).toBe(200);
      const out = JSON.parse(res.body!);
      expect(out.ready).toBe(false);
      expect(out.next).toMatchObject({ key: "intl_shipping", href: "/auto-publish-setup/" });
      expect(out.steps.filter((s: { ok: boolean }) => !s.ok).map((s: { key: string }) => s.key)).toEqual([
        "intl_shipping",
        "profit_policy",
        "fx_rate",
        "auto_publish",
      ]);
      expect(out.fx).toBeNull();
      // The plan's limit (standard: 1,500), whatever the saved policy says.
      expect(out.autoPublish).toEqual({ maxPerDay: 1500, publishedToday: 0 });
    });

    it("is ready once shipping, the profit policy, a fresh FX rate and auto-publish are all in place", async () => {
      fakeDb = createFakeDb([[{ policy: "fp-1", location: "loc-1", intl: 2500 }]]);
      getProfitPolicyMock.mockResolvedValueOnce({ ebayFees: [] });
      getFxQuoteMock.mockResolvedValueOnce({ usdPerJpy: 1 / 150, rateDate: new Date().toISOString().slice(0, 10), fetchedAt: new Date() });
      getAutoPublishPolicyMock.mockResolvedValueOnce({ ...AP_OFF, enabled: true, acknowledgedListingFees: true, maxPerDay: 2 });
      const res = await callHandler(makeEvent("GET", "/admin/auto-publish/readiness"));
      const out = JSON.parse(res.body!);
      expect(out).toMatchObject({ ready: true, next: null, autoPublish: { maxPerDay: 1500 } });
      expect(out.fx.fresh).toBe(true);
    });
  });

  describe("V15 profit policy", () => {
    const body = {
      ebayFees: [{ label: "落札手数料", rateBps: 1325, fixedUsdCents: 40 }],
      payoutFxSpreadBps: 200,
      costBasis: "product_cost",
      baseFeeRateBps: 0,
      baseFeeFixedJpy: 0,
      minimumProfitJpy: 1000,
      targetMarkupBps: 3000,
      repricing: {
        enabled: false,
        maxIncreaseBps: 1000,
        maxDecreaseBps: 0,
        driftThresholdBps: 300,
        markdown: { enabled: false, afterDays: 30, stepBps: 500, everyDays: 14 },
        maxChangesPerDay: 50,
        onLoss: "hold",
      },
    };

    it("PATCH validates, stamps confirmedAt on the server and audits the change", async () => {
      fakeDb = createFakeDb([]);
      const res = await callHandler(makeEvent("PATCH", "/admin/tenant/profit-policy", {}, { ...body, confirmedAt: "2000-01-01T00:00:00Z" }));
      expect(res.statusCode).toBe(200);
      const saved = setProfitPolicyMock.mock.calls.at(-1)![2] as { confirmedAt: string };
      expect(saved.confirmedAt).not.toBe("2000-01-01T00:00:00Z");
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "profit_policy_updated" }));
    });

    it("PATCH keeps what was read from eBay about shipping, and never takes it from the screen", async () => {
      fakeDb = createFakeDb([]);
      const read = { policyId: "f-ems", usdCents: 1500 };
      getProfitPolicyMock.mockResolvedValueOnce({ ...body, ebayBuyerShipping: read });
      await callHandler(makeEvent("PATCH", "/admin/tenant/profit-policy", {}, { ...body, ebayBuyerShipping: { policyId: "f-ems", usdCents: 9_999_999 } }));
      expect(setProfitPolicyMock.mock.calls.at(-1)![2]).toMatchObject({ ebayBuyerShipping: read });
      await callHandler(makeEvent("PATCH", "/admin/tenant/profit-policy", {}, { ...body, ebayBuyerShipping: read }));
      expect((setProfitPolicyMock.mock.calls.at(-1)![2] as { ebayBuyerShipping?: unknown }).ebayBuyerShipping).toBeUndefined();
    });

    it("PATCH rejects fees that are missing or add up to 100% or more", async () => {
      fakeDb = createFakeDb([]);
      const noFees = await callHandler(makeEvent("PATCH", "/admin/tenant/profit-policy", {}, { ...body, ebayFees: [] }));
      expect(noFees.statusCode).toBe(400);
      const tooHigh = await callHandler(
        makeEvent("PATCH", "/admin/tenant/profit-policy", {}, { ...body, ebayFees: [{ label: "a", rateBps: 5000, fixedUsdCents: 0 }, { label: "b", rateBps: 5000, fixedUsdCents: 0 }] }),
      );
      expect(tooHigh.statusCode).toBe(400);
    });

    it("GET profit-preview holds (with Japanese reasons) when the policy or FX is unknown, never guessing", async () => {
      fakeDb = createFakeDb([[{ priceJpy: 9800, costJpy: 5000, shippingCostUsdCents: null }], []]);
      const res = await callHandler(makeEvent("GET", "/admin/products/p1/profit-preview"));
      expect(res.statusCode).toBe(200);
      const out = JSON.parse(res.body!);
      expect(out.ok).toBe(false);
      expect(out.reasons).toEqual(expect.arrayContaining(["profit_policy_missing"]));
      expect(out.baseSale.ok).toBe(false);
      expect(out.baseSale.messages).toContain("利益の設定がありません");
    });

    it("GET profit-preview returns the floor and target with the profit at each", async () => {
      getProfitPolicyMock.mockResolvedValueOnce({ ...body, confirmedAt: "2026-12-14T00:00:00.000Z" });
      getFxQuoteMock.mockResolvedValueOnce({ usdPerJpy: 1 / 150, rateDate: new Date().toISOString().slice(0, 10), fetchedAt: new Date() });
      fakeDb = createFakeDb([[{ priceJpy: 9800, costJpy: 5000, shippingCostUsdCents: null }], [{ lastSyncedPriceUsdCents: 7000, repricedUsdCents: null, pausedReason: null }]]);
      const res = await callHandler(makeEvent("GET", "/admin/products/p1/profit-preview"));
      const out = JSON.parse(res.body!);
      expect(out.ok).toBe(true);
      expect(out.costBasis).toBe("product_cost");
      expect(out.atFloor.netJpy - out.atFloor.profitJpy).toBe(5000);
      expect(out.atFloor.profitJpy).toBeGreaterThanOrEqual(1000);
      expect(out.atTarget.profitJpy).toBeGreaterThanOrEqual(1500);
      expect(out.atDouble.priceUsdCents).toBe(out.targetUsdCents * 2);
      expect(out.atDouble.netJpy).toBeGreaterThan(out.atTarget.netJpy);
      expect(out.floorUsdCents).toBeLessThan(out.targetUsdCents);
      expect(out.current.priceUsdCents).toBe(7000);
      expect(out.rates.jpyPerUsd).toBeCloseTo(150, 5);
      expect(out.rates.payoutJpyPerUsd).toBeLessThanOrEqual(150);
      expect(out.rates.shippingJpy).toBeGreaterThan(0);
      // BASE fees were never entered in product_cost mode: no BASE profit is shown, never a guessed fee.
      expect(out.baseSale).toEqual({ ok: false, reasons: ["base_fees_unknown"], messages: ["BASEの手数料が未入力です"] });
    });

    it("GET profit-preview shows the BASE-side profit from the merchant's own BASE fees", async () => {
      getProfitPolicyMock.mockResolvedValueOnce({ ...body, baseFeeRateBps: 660, baseFeeFixedJpy: 40, baseFeesSet: true, confirmedAt: "2026-12-14T00:00:00.000Z" });
      fakeDb = createFakeDb([[{ priceJpy: 9800, costJpy: 5000, shippingCostUsdCents: null }], []]);
      const res = await callHandler(makeEvent("GET", "/admin/products/p1/profit-preview"));
      const out = JSON.parse(res.body!);
      // fees = ceil(9800 * 6.6%) + 40 = 647 + 40; profit = 9800 - 5000 - 687 - 600 (domestic shipping)
      expect(out.baseSale).toMatchObject({ ok: true, priceJpy: 9800, costJpy: 5000, feesJpy: 687, shippingJpy: 600, profitJpy: 3513 });
    });
  });

  it("POST /admin/products/{id}/draft-price stores the price in cents and records an audit log entry", async () => {
    fakeDb = createFakeDb([[{ id: "draft-1", suggestedPriceUsd: 1999, sourceContentHash: "h", sourcePriceJpy: 3000 }], [{ id: "p1", priceJpy: 3000, contentHash: "h" }]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-price", {}, { suggestedPriceUsd: 24.99 }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ productId: "p1", suggestedPriceUsdCents: 2499 });
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ action: "ai_draft_price_corrected", entityId: "draft-1", after: { suggestedPriceUsdCents: 2499 } }),
    );
  });

  it("POST /admin/products/{id}/draft-seo-keywords returns 400 when seoKeywords isn't a string array", async () => {
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-seo-keywords", {}, { seoKeywords: "not-an-array" }));
    expect(res.statusCode).toBe(400);
  });

  it("POST /admin/products/{id}/draft-seo-keywords replaces the keyword list, trimming and de-duplicating", async () => {
    fakeDb = createFakeDb([[{ id: "draft-1", seoKeywords: ["old"] }]]);
    const res = await callHandler(
      makeEvent("POST", "/admin/products/p1/draft-seo-keywords", {}, { seoKeywords: [" mug ", "mug", "ceramic", ""] }),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ productId: "p1", seoKeywords: ["mug", "ceramic"] });
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ action: "ai_draft_seo_keywords_corrected", entityId: "draft-1" }),
    );
  });

  it("POST /admin/products/{id}/draft-notes returns 404 when no draft exists", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-notes", {}, { internalNotes: "追加撮影を依頼済み" }));
    expect(res.statusCode).toBe(404);
  });

  it("POST /admin/products/{id}/draft-notes saves a trimmed note, and null clears it", async () => {
    fakeDb = createFakeDb([[{ id: "draft-1" }]]);
    const res = await callHandler(makeEvent("POST", "/admin/products/p1/draft-notes", {}, { internalNotes: "  追加撮影を依頼済み  " }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ productId: "p1", internalNotes: "追加撮影を依頼済み" });

    fakeDb = createFakeDb([[{ id: "draft-1" }]]);
    const res2 = await callHandler(makeEvent("POST", "/admin/products/p1/draft-notes", {}, { internalNotes: "" }));
    expect(JSON.parse(res2.body!)).toEqual({ productId: "p1", internalNotes: null });
  });

  it("GET /admin/sync-errors asks for this tenant's open or closed errors, of one product when given", async () => {
    fakeDb = createFakeDb([]);
    listSyncErrorsMock.mockResolvedValueOnce([{ id: "e1", productId: "p1", times: 3 }]);
    const res = await callHandler(makeEvent("GET", "/admin/sync-errors", { resolved: "false", productId: "p1" }));
    expect(JSON.parse(res.body!)).toEqual({ syncErrors: [{ id: "e1", productId: "p1", times: 3 }] });
    expect(listSyncErrorsMock).toHaveBeenLastCalledWith(fakeDb, TENANT_A, { resolved: false, productId: "p1" });
    await callHandler(makeEvent("GET", "/admin/sync-errors", { resolved: "true" }));
    expect(listSyncErrorsMock).toHaveBeenLastCalledWith(fakeDb, TENANT_A, { resolved: true, productId: undefined });
  });

  it("GET /admin/sync-errors/{id} answers one error, or 404", async () => {
    fakeDb = createFakeDb([]);
    getSyncErrorMock.mockResolvedValueOnce({ error: { id: "e1" }, history: [] });
    const res = await callHandler(makeEvent("GET", "/admin/sync-errors/e1"));
    expect(JSON.parse(res.body!)).toEqual({ error: { id: "e1" }, history: [] });
    expect(getSyncErrorMock).toHaveBeenLastCalledWith(fakeDb, TENANT_A, "e1");
    expect((await callHandler(makeEvent("GET", "/admin/sync-errors/e2"))).statusCode).toBe(404);
  });

  const TOKYO = { country: "JP", postalCode: "100-0001" };
  const place = (merchantLocationKey: string, address?: object, merchantLocationStatus = "ENABLED") => ({ merchantLocationKey, merchantLocationStatus, location: { address } });

  it("GET /admin/ebay/location says which of the seller's places eBay lists from, and the current one", async () => {
    fakeDb = createFakeDb([[{ current: "tokyo" }]]);
    const places = [place("no-address"), place("off", TOKYO, "DISABLED"), place("tokyo", TOKYO), place("city", { country: "JP", city: "大阪市", stateOrProvince: "大阪府" })];
    listInventoryLocationsMock.mockResolvedValueOnce(places);
    const res = await callHandler(makeEvent("GET", "/admin/ebay/location", {}));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body!) as { locations: { merchantLocationKey: string; usable: boolean }[]; current: string };
    expect(body.current).toBe("tokyo");
    expect(body.locations.map((l) => [l.merchantLocationKey, l.usable])).toEqual([["no-address", false], ["off", false], ["tokyo", true], ["city", true]]);
  });

  it("POST /admin/ebay/location uses the place the seller picked, not the first one", async () => {
    fakeDb = createFakeDb([]);
    listInventoryLocationsMock.mockResolvedValue([place("osaka", TOKYO), place("tokyo", TOKYO), place("no-address")]);
    const post = async (body: unknown) => {
      const res = await callHandler(makeEvent("POST", "/admin/ebay/location", {}, body));
      return [res.statusCode, JSON.parse(res.body!)];
    };
    expect(await post({ merchantLocationKey: "tokyo" })).toEqual([200, { merchantLocationKey: "tokyo", reused: true }]);
    expect(await post({ merchantLocationKey: "no-address" })).toEqual([409, expect.objectContaining({ error: "location_not_usable" })]);
    // An address was typed although a usable place exists: no duplicate is made.
    expect(await post({ merchantLocationKey: "warehouse-1", address: TOKYO })).toEqual([200, { merchantLocationKey: "osaka", reused: true }]);
    expect(createInventoryLocationMock).not.toHaveBeenCalled();
    listInventoryLocationsMock.mockReset().mockResolvedValue([]);
  });

  it("POST /admin/ebay/location leaves a place without a country alone and registers a new one", async () => {
    fakeDb = createFakeDb([]);
    listInventoryLocationsMock.mockResolvedValueOnce([place("warehouse-1")]);
    const res = await callHandler(makeEvent("POST", "/admin/ebay/location", {}, { merchantLocationKey: "warehouse-1", address: TOKYO }));
    expect(res.statusCode).toBe(201);
    expect(createInventoryLocationMock).toHaveBeenCalledWith("token", "warehouse-1-2", TOKYO);
    const noCountry = await callHandler(makeEvent("POST", "/admin/ebay/location", {}, { merchantLocationKey: "x", address: { postalCode: "100-0001" } }));
    expect(noCountry.statusCode).toBe(400);
  });

  it("POST /admin/ebay/location creates the location and records an audit log entry", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(
      makeEvent("POST", "/admin/ebay/location", {}, {
        merchantLocationKey: "osaka-main",
        address: {
          addressLine1: "Nagata 3-8-15-415",
          city: "Osaka-shi Joto-ku",
          stateOrProvince: "Osaka",
          postalCode: "536-0022",
          country: "JP",
        },
      }),
    );
    expect(res.statusCode).toBe(201);
    expect(createInventoryLocationMock).toHaveBeenCalledWith(
      "token",
      "osaka-main",
      expect.objectContaining({ postalCode: "536-0022" }),
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ action: "ebay_inventory_location_created", entityId: "osaka-main" }),
    );
  });

  it("POST /admin/ebay/location returns 400 when address is missing", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("POST", "/admin/ebay/location", {}, {}));
    expect(res.statusCode).toBe(400);
  });

  it("POST /admin/ebay/location returns 409 when no eBay account is connected", async () => {
    fakeDb = createFakeDb([]);
    listConnectedAccountIdsMock.mockResolvedValueOnce([]);
    const res = await callHandler(
      makeEvent("POST", "/admin/ebay/location", {}, {
        merchantLocationKey: "osaka-main",
        address: { addressLine1: "a", city: "b", stateOrProvince: "c", postalCode: "d", country: "JP" },
      }),
    );
    expect(res.statusCode).toBe(409);
  });

  it("POST /admin/ebay/webhook-setup creates a per-tenant tokened destination and subscription", async () => {
    process.env.EBAY_WEBHOOK_ENDPOINT_URL = "https://api.example.com/webhooks/ebay/notifications";
    getAppCredentialsMock.mockResolvedValueOnce({ clientId: "cid", clientSecret: "ebay-csecret", webhookVerificationToken: "verify-me" });
    signWebhookDestinationTokenMock.mockClear().mockReturnValue("webhook-token");
    fakeDb = createFakeDb([]);
    const res = await callHandler(
      makeEvent("POST", "/admin/ebay/webhook-setup", {}, { topicId: "LISTING", alertEmail: "ops@example.com" }),
    );
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body!)).toEqual({ destinationId: "dest-1", subscriptionId: "sub-1" });
    expect(updateNotificationConfigMock).toHaveBeenCalledWith("token", "ops@example.com");
    // Production-readiness fix: registers each tenant's own /{token}-suffixed destination
    // URL, not the shared bare one every tenant used to collide on -- see ebay-webhook's
    // handleNotification, which now reads this same token back to resolve the real tenant.
    expect(signWebhookDestinationTokenMock).toHaveBeenCalledWith("ebay-csecret", TENANT_A);
    expect(createNotificationDestinationMock).toHaveBeenCalledWith(
      "token",
      "AI EC Platform",
      "https://api.example.com/webhooks/ebay/notifications/webhook-token",
      "verify-me",
    );
    expect(createNotificationSubscriptionMock).toHaveBeenCalledWith("token", "LISTING", "dest-1");
  });

  it("POST /admin/ebay/webhook-setup returns 400 without a topicId or alertEmail", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("POST", "/admin/ebay/webhook-setup", {}, {}));
    expect(res.statusCode).toBe(400);
  });

  it("POST /admin/ebay/webhook-setup returns 409 when no verification token is configured", async () => {
    getAppCredentialsMock.mockResolvedValueOnce({ clientId: "cid" });
    fakeDb = createFakeDb([]);
    const res = await callHandler(
      makeEvent("POST", "/admin/ebay/webhook-setup", {}, { topicId: "LISTING", alertEmail: "ops@example.com" }),
    );
    expect(res.statusCode).toBe(409);
  });

  it("POST /admin/ebay/platform-notification-setup subscribes to FixedPriceTransaction at a per-tenant, signed-token endpoint URL", async () => {
    process.env.EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL = "https://api.example.com/webhooks/ebay/platform-notifications";
    signWebhookDestinationTokenMock.mockClear().mockReturnValue("webhook-token");
    getAppCredentialsMock.mockResolvedValueOnce({ clientId: "cid", clientSecret: "ebay-csecret", ruName: "ru" });
    fakeDb = createFakeDb([]);
    const res = await callHandler(
      makeEvent("POST", "/admin/ebay/platform-notification-setup", {}, { alertEmail: "ops@example.com" }),
    );
    expect(res.statusCode).toBe(201);
    // 大量notification abuse対策 (round 14): the registered destination is no longer the
    // bare, fully-guessable static path -- a per-tenant HMAC token is appended, minted from
    // this tenant's own authenticated session, never from client input.
    expect(signWebhookDestinationTokenMock).toHaveBeenCalledWith("ebay-csecret", TENANT_A);
    expect(subscribeToFixedPriceTransactionNotificationsMock).toHaveBeenCalledWith(
      "token",
      "https://api.example.com/webhooks/ebay/platform-notifications/webhook-token",
      "ops@example.com",
    );
  });

  it("GET /admin/ebay/platform-notification-status says whether the shop turned the eBay sale notification on", async () => {
    fakeDb = createFakeDb([[]]);
    let res = await callHandler(makeEvent("GET", "/admin/ebay/platform-notification-status"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ enabled: false, enabledAt: null });

    fakeDb = createFakeDb([[{ createdAt: "2026-12-22T03:00:00.000Z" }], []]);
    res = await callHandler(makeEvent("GET", "/admin/ebay/platform-notification-status"));
    expect(JSON.parse(res.body!)).toEqual({ enabled: true, enabledAt: "2026-12-22T03:00:00.000Z" });

    // Turned on before the shop switched to another eBay account: off for the new account.
    fakeDb = createFakeDb([[{ createdAt: new Date("2026-12-22T03:00:00.000Z") }], [{ createdAt: new Date("2026-12-23T01:00:00.000Z") }]]);
    res = await callHandler(makeEvent("GET", "/admin/ebay/platform-notification-status"));
    expect(JSON.parse(res.body!)).toEqual({ enabled: false, enabledAt: null });

    // Turned on again after the switch.
    fakeDb = createFakeDb([[{ createdAt: new Date("2026-12-23T02:00:00.000Z") }], [{ createdAt: new Date("2026-12-23T01:00:00.000Z") }]]);
    res = await callHandler(makeEvent("GET", "/admin/ebay/platform-notification-status"));
    expect(JSON.parse(res.body!)).toEqual({ enabled: true, enabledAt: "2026-12-23T02:00:00.000Z" });
  });

  it("POST /admin/ebay/platform-notification-setup mints a different token for a different tenant", async () => {
    process.env.EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL = "https://api.example.com/webhooks/ebay/platform-notifications";
    subscribeToFixedPriceTransactionNotificationsMock.mockClear();
    signWebhookDestinationTokenMock.mockClear();
    signWebhookDestinationTokenMock.mockReturnValueOnce("token-for-a").mockReturnValueOnce("token-for-b");
    fakeDb = createFakeDb([]);

    await callHandler(makeEvent("POST", "/admin/ebay/platform-notification-setup", {}, { alertEmail: "a@example.com" }));
    await callHandler(
      makeEvent("POST", "/admin/ebay/platform-notification-setup", {}, { alertEmail: "b@example.com" }, { email: "b@example.com", "custom:tenant_id": "tenant-b" }),
    );

    const urls = subscribeToFixedPriceTransactionNotificationsMock.mock.calls.map((c) => c[1] as string);
    expect(urls[0]).toContain("token-for-a");
    expect(urls[1]).toContain("token-for-b");
    expect(urls[0]).not.toBe(urls[1]);
  });

  it("POST /admin/ebay/platform-notification-setup returns 400 without an alertEmail", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("POST", "/admin/ebay/platform-notification-setup", {}, {}));
    expect(res.statusCode).toBe(400);
  });

  it("POST /admin/ebay/platform-notification-setup returns 500 when the endpoint URL is not configured", async () => {
    delete process.env.EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL;
    fakeDb = createFakeDb([]);
    const res = await callHandler(
      makeEvent("POST", "/admin/ebay/platform-notification-setup", {}, { alertEmail: "ops@example.com" }),
    );
    expect(res.statusCode).toBe(500);
  });

  it("POST /admin/ebay/platform-notification-setup returns 409 when no eBay account is connected", async () => {
    process.env.EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL = "https://api.example.com/webhooks/ebay/platform-notifications";
    listConnectedAccountIdsMock.mockResolvedValueOnce([]);
    fakeDb = createFakeDb([]);
    const res = await callHandler(
      makeEvent("POST", "/admin/ebay/platform-notification-setup", {}, { alertEmail: "ops@example.com" }),
    );
    expect(res.statusCode).toBe(409);
  });

  it("POST /admin/ebay/policies opts in, creates the three business policies, and persists their ids", async () => {
    fakeDb = createFakeDb([[]]); // no existing policy ids yet
    const res = await callHandler(makeEvent("POST", "/admin/ebay/policies"));
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body!)).toEqual({
      fulfillmentPolicyId: "fp-1",
      paymentPolicyId: "pp-1",
      returnPolicyId: "rp-1",
    });
    expect(optInToBusinessPoliciesMock).toHaveBeenCalledWith("token");
    expect((fakeDb as { update: ReturnType<typeof vi.fn> }).update).toHaveBeenCalledWith(expect.anything());
  });

  it("GET /admin/ebay/policies lists the seller's own eBay policies with the current choice, creating nothing", async () => {
    createFulfillmentPolicyMock.mockClear();
    optInToBusinessPoliciesMock.mockClear();
    fakeDb = createFakeDb([[{ fulfillmentPolicyId: "f-ems", paymentPolicyId: "p-1", returnPolicyId: null }]]);
    const res = await callHandler(makeEvent("GET", "/admin/ebay/policies"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({
      ...sellerPolicies,
      fulfillment: [{ ...sellerPolicies.fulfillment[0], buyerPays: { usdCents: 1500, dearestUsdCents: 1500, unknown: false } }],
      selected: { fulfillmentPolicyId: "f-ems", paymentPolicyId: "p-1", returnPolicyId: null },
    });
    // What was just read is what the prices go by from now on.
    expect(saveEbayBuyerShippingMock).toHaveBeenLastCalledWith(fakeDb, expect.any(String), "f-ems", 1500);
    expect(createFulfillmentPolicyMock).not.toHaveBeenCalled();
    expect(optInToBusinessPoliciesMock).not.toHaveBeenCalled();
  });

  it("GET /admin/ebay/policies says plainly when eBay cannot be read", async () => {
    listBusinessPoliciesMock.mockRejectedValueOnce(new Error("eBay API 400: not eligible"));
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("GET", "/admin/ebay/policies"));
    expect(res.statusCode).toBe(502);
    expect(JSON.parse(res.body!)).toMatchObject({ error: "ebay_policies_unreadable", message: "eBay API 400: not eligible" });
  });

  it("PATCH /admin/ebay/policies saves only ids that are the seller's own, and records the names", async () => {
    fakeDb = createFakeDb([]);
    const bad = await callHandler(makeEvent("PATCH", "/admin/ebay/policies", {}, { fulfillmentPolicyId: "f-ems", paymentPolicyId: "p-1", returnPolicyId: "someone-else" }));
    expect(bad.statusCode).toBe(400);
    expect((fakeDb as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();

    const ok = await callHandler(makeEvent("PATCH", "/admin/ebay/policies", {}, { fulfillmentPolicyId: "f-ems", paymentPolicyId: "p-1", returnPolicyId: "r-30" }));
    expect(ok.statusCode).toBe(200);
    expect((fakeDb as { update: ReturnType<typeof vi.fn> }).update).toHaveBeenCalledTimes(1);
    expect(saveEbayBuyerShippingMock).toHaveBeenLastCalledWith(fakeDb, expect.any(String), "f-ems", 1500);
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "ebay_business_policies_selected", after: expect.objectContaining({ return: { id: "r-30", name: "30 days" } }) }),
    );
  });

  it("POST /admin/ebay/policies is idempotent: reuses already-persisted ids instead of creating a second set", async () => {
    optInToBusinessPoliciesMock.mockClear();
    createFulfillmentPolicyMock.mockClear();
    fakeDb = createFakeDb([
      [{ ebayFulfillmentPolicyId: "fp-existing", ebayPaymentPolicyId: "pp-existing", ebayReturnPolicyId: "rp-existing" }],
    ]);
    const res = await callHandler(makeEvent("POST", "/admin/ebay/policies"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({
      fulfillmentPolicyId: "fp-existing",
      paymentPolicyId: "pp-existing",
      returnPolicyId: "rp-existing",
      alreadyConfigured: true,
    });
    expect(optInToBusinessPoliciesMock).not.toHaveBeenCalled();
    expect(createFulfillmentPolicyMock).not.toHaveBeenCalled();
  });

  it("POST /admin/products/{id}/cross-list asks for the English text, marked when the seller wants to read it first", async () => {
    for (const [body, message] of [
      [{ channel: "ebay", reviewFirst: true }, { retry: expect.stringMatching(/^review:/), reviewFirst: true }],
      [{ channel: "ebay" }, { retry: expect.stringMatching(/^cross-list:/) }],
    ] as const) {
      enqueueMock.mockClear();
      fakeDb = createFakeDb([[{ sourceChannel: "base" }], [], [], []]);
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/cross-list", {}, body));
      expect(JSON.parse(res.body!)).toEqual({ status: "drafting" });
      expect(enqueueMock).toHaveBeenCalledTimes(1);
      expect(enqueueMock.mock.calls[0]![1]).toEqual({ type: "ai_generate", tenantId: TENANT_A, productId: "p1", ...message });
    }
  });

  it("GET /admin/orders/{id}/ship-to reads the address live, is never cached, and never logs it", async () => {
    const shipTo = { address: { line1: "1 Main St" }, cancelled: false };
    getOrderShipToMock.mockResolvedValueOnce(shipTo);
    fakeDb = createFakeDb([[{ channel: "ebay", externalOrderId: "12-345" }]]);
    const ok = (await callHandler(makeEvent("GET", "/admin/orders/o1/ship-to"))) as { statusCode: number; body: string; headers: Record<string, string> };
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toEqual(shipTo);
    expect(ok.headers["Cache-Control"]).toBe("no-store");
    expect(getOrderShipToMock).toHaveBeenCalledWith(expect.anything(), "12-345");

    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    getOrderShipToMock.mockRejectedValueOnce(new Error("1 Main St"));
    fakeDb = createFakeDb([[{ channel: "ebay", externalOrderId: "12-345" }]]);
    expect((await callHandler(makeEvent("GET", "/admin/orders/o1/ship-to"))).statusCode).toBe(502);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Main St");
    logged.mockRestore();

    getOrderShipToMock.mockClear();
    fakeDb = createFakeDb([[]]);
    expect((await callHandler(makeEvent("GET", "/admin/orders/other/ship-to"))).statusCode).toBe(404);
    expect(getOrderShipToMock).not.toHaveBeenCalled();
  });

  it("GET /admin/orders/{id}/ship-to asks BASE for a BASE order, never cached and never logged", async () => {
    const read = vi.spyOn(BaseAdapter.prototype, "getOrderShipTo");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ask = async () => {
      fakeDb = createFakeDb([[{ channel: "base", externalOrderId: "KEY1" }]]);
      return (await callHandler(makeEvent("GET", "/admin/orders/o1/ship-to"))) as { statusCode: number; body: string; headers: Record<string, string> };
    };
    try {
      read.mockResolvedValueOnce({ address: { line1: "渋谷区2-2" } } as never);
      const ok = await ask();
      expect([ok.statusCode, JSON.parse(ok.body), ok.headers["Cache-Control"]]).toEqual([200, { address: { line1: "渋谷区2-2" } }, "no-store"]);
      expect(read).toHaveBeenCalledWith(expect.anything(), "KEY1");
      read.mockRejectedValueOnce(new Error("渋谷区2-2"));
      const failed = await ask();
      expect(failed.statusCode).toBe(502);
      expect(failed.body + JSON.stringify(logged.mock.calls)).not.toContain("渋谷区");
      listConnectedAccountIdsMock.mockResolvedValueOnce([]);
      expect((await ask()).statusCode).toBe(409);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      read.mockRestore();
      logged.mockRestore();
    }
  });

  it("GET /admin/orders/ebay-to-ship reads the shop's own orders 50 at a time, and gives addresses only when asked", async () => {
    const one = { address: { line1: "1 Main St" }, referenceId: "R1", shipBy: "2026-12-30T07:59:59.000Z", cancelled: false };
    getOrdersToShipMock.mockImplementation(async (_t: string, ids: string[]) => new Map(ids.map((id) => [id, one])));
    const rows = Array.from({ length: 60 }, (_, i) => ({ externalOrderId: `12-${i}` }));
    fakeDb = createFakeDb([rows]);
    const quiet = (await callHandler(makeEvent("GET", "/admin/orders/ebay-to-ship"))) as { statusCode: number; body: string; headers: Record<string, string> };
    expect(quiet.statusCode).toBe(200);
    expect(quiet.headers["Cache-Control"]).toBe("no-store");
    expect(quiet.body).not.toMatch(/Main St|R1/);
    expect(JSON.parse(quiet.body).orders["12-59"]).toEqual({ shipBy: one.shipBy, cancelled: false });
    expect(getOrdersToShipMock.mock.calls.map((c) => c[1].length)).toEqual([50, 10]);

    fakeDb = createFakeDb([rows.slice(0, 1)]);
    expect(JSON.parse((await callHandler(makeEvent("GET", "/admin/orders/ebay-to-ship", { addresses: "1" }))).body!)).toEqual({ orders: { "12-0": one }, nextOffset: null });

    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    getOrdersToShipMock.mockReset().mockRejectedValueOnce(new Error("1 Main St"));
    fakeDb = createFakeDb([rows.slice(0, 1)]);
    expect((await callHandler(makeEvent("GET", "/admin/orders/ebay-to-ship"))).statusCode).toBe(502);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Main St");
    logged.mockRestore();
    getOrdersToShipMock.mockClear();
    fakeDb = createFakeDb([[]]);
    expect(JSON.parse((await callHandler(makeEvent("GET", "/admin/orders/ebay-to-ship"))).body!)).toEqual({ orders: {}, nextOffset: null });
    expect(getOrdersToShipMock).not.toHaveBeenCalled();
  });

  it("GET /admin/ebay/site-listings reads the asked page, and says so when eBay cannot be read", async () => {
    const listing = { itemId: "1", title: "Old Coin", sku: null, price: null, quantityAvailable: 1, imageUrl: null, pageUrl: "https://www.ebay.com/itm/1" };
    listActiveSiteListingsMock.mockResolvedValueOnce({ listings: [listing], total: 201, pages: 2 });
    fakeDb = createFakeDb([[], [], []]);
    const ok = await callHandler(makeEvent("GET", "/admin/ebay/site-listings", { page: "2" }));
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body!)).toEqual({ page: 2, pages: 2, listings: [{ ...listing, maybeSame: null }] });
    expect(listActiveSiteListingsMock).toHaveBeenCalledWith(expect.anything(), 2);

    listActiveSiteListingsMock.mockRejectedValueOnce(new Error("eBay 500"));
    expect((await callHandler(makeEvent("GET", "/admin/ebay/site-listings"))).statusCode).toBe(502);
    listConnectedAccountIdsMock.mockResolvedValueOnce([]);
    expect((await callHandler(makeEvent("GET", "/admin/ebay/site-listings"))).statusCode).toBe(409);
  });

  it("GET /admin/products/{id}/ebay-page returns eBay's real page and compares its photos with BASE", async () => {
    fakeDb = createFakeDb([[{ images: ["https://b/1.jpg", "https://b/2.jpg"] }], [{ externalId: "base-1", status: "published" }]]);
    getListingSnapshotMock.mockResolvedValueOnce({
      listingId: "1234567890",
      pageUrl: "https://www.ebay.com/itm/1234567890",
      offerStatus: "PUBLISHED",
      imageUrls: ["https://other/1.jpg"],
    });
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/ebay-page"));
    expect(res.statusCode).toBe(200);
    expect(getListingSnapshotMock).toHaveBeenCalledWith(expect.anything(), "base-1");
    expect(JSON.parse(res.body!)).toEqual({
      linked: true,
      sku: "base-1",
      status: "published",
      listingId: "1234567890",
      pageUrl: "https://www.ebay.com/itm/1234567890",
      offerStatus: "PUBLISHED",
      priceChanged: null,
      ebayImageCount: 1,
      baseImageCount: 2,
      sellersOwn: false,
      photosMatchBase: false,
      skippedImageCount: 0,
      skippedImagesNote: null,
    });
  });

  it("GET /admin/products/{id}/ebay-page counts a photo left off as too small as matching, and says so", async () => {
    const photos = ["https://b/1.jpg", "https://b/small.jpg", "https://b/3.jpg"];
    const imageSizes = { "https://b/1.jpg": [1280, 1280], "https://b/small.jpg": [400, 300], "https://b/3.jpg": [900, 600] };
    fakeDb = createFakeDb([[{ images: photos, imageSizes }], [{ externalId: "base-1", status: "published" }]]);
    getListingSnapshotMock.mockResolvedValueOnce({
      listingId: "1",
      pageUrl: "https://www.ebay.com/itm/1",
      offerStatus: "PUBLISHED",
      imageUrls: ["https://b/1.jpg", "https://b/3.jpg"],
    });
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/ebay-page"));
    const body = JSON.parse(res.body!) as Record<string, unknown>;
    expect(body).toMatchObject({ photosMatchBase: true, ebayImageCount: 2, baseImageCount: 3, skippedImageCount: 1 });
    expect(body.skippedImagesNote).toContain("写真1枚は小さすぎるため");
  });

  it("GET /admin/products/{id}/ebay-page says photosMatchBase when eBay has exactly the BASE photos", async () => {
    const photos = ["https://b/1.jpg", "https://b/2.jpg"];
    fakeDb = createFakeDb([[{ images: photos }], [{ externalId: "base-1", status: "published" }]]);
    getListingSnapshotMock.mockResolvedValueOnce({ listingId: "1", pageUrl: "https://www.ebay.com/itm/1", offerStatus: "PUBLISHED", imageUrls: photos });
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/ebay-page"));
    expect(JSON.parse(res.body!)).toMatchObject({ photosMatchBase: true, ebayImageCount: 2, baseImageCount: 2 });
  });

  it("GET /admin/products/{id}/ebay-page says when eBay sells it at a price this service did not send", async () => {
    const read = async (price: unknown, listing: object = {}, pageUrl: string | null = "https://www.ebay.com/itm/1") => {
      fakeDb = createFakeDb([[{ images: [] }], [{ externalId: "base-1", status: "published", sentUsdCents: 5000, ...listing }]]);
      getListingSnapshotMock.mockResolvedValueOnce({ listingId: "1", pageUrl, offerStatus: "PUBLISHED", imageUrls: [], price });
      return (JSON.parse((await callHandler(makeEvent("GET", "/admin/products/product-1/ebay-page"))).body!) as { priceChanged: unknown }).priceChanged;
    };
    const usd = (cents: number) => ({ cents, currency: "USD" });
    expect(await read(usd(4000))).toEqual({ ebayUsdCents: 4000, sentUsdCents: 5000 });
    expect(await read(usd(5000))).toBeNull();
    expect(await read({ cents: 4000, currency: "GBP" })).toBeNull();
    expect(await read(null)).toBeNull();
    expect(await read(usd(4000), { sentUsdCents: null })).toBeNull();
    expect(await read(usd(4000), { status: "error" })).toBeNull();
    expect(await read(usd(4000), {}, null)).toBeNull();
  });

  it("GET /admin/products/{id}/ebay-page reports not linked without calling eBay", async () => {
    getListingSnapshotMock.mockClear();
    fakeDb = createFakeDb([[{ images: [] }], []]);
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/ebay-page"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ linked: false });
    expect(getListingSnapshotMock).not.toHaveBeenCalled();
  });

  it("GET /admin/products/{id}/ebay-page returns 502 (no eBay detail leaked) when eBay fails", async () => {
    fakeDb = createFakeDb([[{ images: [] }], [{ externalId: "base-1", status: "published" }]]);
    getListingSnapshotMock.mockRejectedValueOnce(new Error("eBay API error 401: token secret-ish detail"));
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/ebay-page"));
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain("secret-ish");
  });

  it("GET /admin/products/{id}/ebay-page returns 404 for another tenant's or unknown product", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("GET", "/admin/products/missing/ebay-page"));
    expect(res.statusCode).toBe(404);
  });

  it("POST /admin/products/{id}/link-ebay-listing returns 404 for an unknown product", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(
      makeEvent("POST", "/admin/products/missing/link-ebay-listing", {}, { externalId: "sku-1" }),
    );
    expect(res.statusCode).toBe(404);
  });

  it("GET /admin/sync/confidence returns the computed score for a channel", async () => {
    computeSyncConfidenceMock.mockResolvedValueOnce({
      channel: "ebay",
      score: 63,
      windowHours: 24,
      successCount: 2,
      failureCount: 2,
      outOfOrderEventCount: 1,
      totalEventCount: 4,
    });
    const res = await callHandler(makeEvent("GET", "/admin/sync/confidence", { channel: "ebay" }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({ channel: "ebay", score: 63 });
    expect(computeSyncConfidenceMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "ebay", undefined);
  });

  it("GET /admin/sync/confidence returns 400 without a channel", async () => {
    const res = await callHandler(makeEvent("GET", "/admin/sync/confidence"));
    expect(res.statusCode).toBe(400);
  });

  it("GET /admin/products/{id}/dynamic-safety-stock returns the recommended buffer for a product", async () => {
    computeDynamicSafetyStockMock.mockResolvedValueOnce({
      productId: "product-1",
      channel: "ebay",
      recommendedBuffer: 2,
      salesPerDay: 3,
      windowDays: 7,
      pollIntervalMinutes: 1,
      confidenceScore: 90,
      riskMultiplier: 1,
    });
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/dynamic-safety-stock"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({ productId: "product-1", recommendedBuffer: 2 });
    expect(computeDynamicSafetyStockMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "product-1", "ebay");
  });

  it("GET /admin/products/{id}/stockout-risk returns the predicted stockout risk for a product", async () => {
    predictStockoutRiskMock.mockResolvedValueOnce({
      productId: "product-1",
      daysUntilStockout: 1.5,
      highRisk: true,
      salesPerDay: 2,
      currentQuantity: 3,
      windowDays: 7,
    });
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/stockout-risk"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({ productId: "product-1", highRisk: true, daysUntilStockout: 1.5 });
    expect(predictStockoutRiskMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "product-1");
  });

  it("GET /admin/products/{id}/customs-risk flags a lithium-battery keyword found in the product's own title", async () => {
    fakeDb = createFakeDb([
      [{ id: "product-1", title: "モバイルバッテリー 10000mAh", descriptionJa: "", material: null }],
      [], // no AI draft yet
    ]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/customs-risk"));

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body!);
    expect(body.hasRisk).toBe(true);
    expect(body.flags).toEqual([expect.objectContaining({ category: "lithium_battery" })]);
  });

  it("GET /admin/products/{id}/customs-risk also scans the AI-generated English draft, not just the Japanese source", async () => {
    fakeDb = createFakeDb([
      [{ id: "product-1", title: "充電器セット", descriptionJa: "普通の充電器です。", material: null }],
      [{ titleEn: "Charger Set", descriptionHtmlEn: "Includes a rechargeable lithium battery pack." }],
    ]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/customs-risk"));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!).hasRisk).toBe(true);
  });

  it("GET /admin/products/{id}/customs-risk reports no risk for an ordinary product", async () => {
    fakeDb = createFakeDb([[{ id: "product-1", title: "陶器の花瓶", descriptionJa: "手作りです。", material: "陶器" }], []]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/customs-risk"));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ flags: [], hasRisk: false });
  });

  it("GET /admin/products/{id}/customs-risk returns 404 for a product that doesn't exist", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("GET", "/admin/products/missing/customs-risk"));
    expect(res.statusCode).toBe(404);
  });

  it("GET /admin/products/{id}/dynamic-price computes a recommended price using a real FX rate and the platform defaults", async () => {
    fakeDb = createFakeDb([
      [{ id: "product-1", priceJpy: 99999, costJpy: 10000, shippingCostUsdCents: null, targetMarginBasisPoints: null, createdAt: new Date() }],
      [{ intlShippingJpy: null, markupBps: null }], // tenant pricing defaults -- none set
    ]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/dynamic-price"));

    expect(res.statusCode).toBe(200);
    expect(fetchFxRateMock).toHaveBeenCalledTimes(1);
    // No tenant-set default and no order history -> falls back to the platform default (0.3),
    // and this fresh, non-high-demand product gets no learned-margin adjustment.
    // costUsd = 67 (from costJpy=10000, NOT priceJpy=99999); P = (67*1.3 + 0 + 0.40) / 0.85 ≈ 102.94
    expect(JSON.parse(res.body!)).toMatchObject({ recommendedPriceUsd: 102.94, fxSource: "test", marginBaselineSource: "fallback_default" });
  });

  it("GET /admin/products/{id}/dynamic-price uses this product's saved shipping/margin overrides", async () => {
    fakeDb = createFakeDb([
      [{ id: "product-1", priceJpy: 10000, costJpy: 10000, shippingCostUsdCents: 1500, targetMarginBasisPoints: 5000 }],
      [{ intlShippingJpy: null, markupBps: null }],
    ]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/dynamic-price"));

    // costUsd = 67; P = (67*1.5 + 15 + 0.40) / 0.85 ≈ 136.35
    expect(JSON.parse(res.body!)).toMatchObject({ recommendedPriceUsd: 136.35 });
  });

  it("GET /admin/products/{id}/dynamic-price lets query params override the saved config for a hypothetical preview", async () => {
    fakeDb = createFakeDb([
      [{ id: "product-1", priceJpy: 10000, costJpy: 10000, shippingCostUsdCents: null, targetMarginBasisPoints: null }],
      [{ intlShippingJpy: null, markupBps: null }],
    ]);

    const res = await callHandler(
      makeEvent("GET", "/admin/products/product-1/dynamic-price", { shippingUsd: "15", targetMarginRatio: "0.5" }),
    );

    expect(JSON.parse(res.body!)).toMatchObject({ recommendedPriceUsd: 136.35 });
  });

  it("GET /admin/products/{id}/dynamic-price returns 409 when the product has no acquisition cost entered yet", async () => {
    fakeDb = createFakeDb([[{ id: "product-1", priceJpy: 10000, costJpy: null, shippingCostUsdCents: null, targetMarginBasisPoints: null }]]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/dynamic-price"));

    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body!)).toEqual({ error: "cost_not_set" });
  });

  it("GET /admin/products/{id}/dynamic-price learns from the tenant's own order history once there's enough of it, discounted for a stale listing", async () => {
    getTenantMarginHistoryMock.mockResolvedValueOnce({ avgMarkupRatio: 0.2, sampleSize: 10 });
    predictStockoutRiskMock.mockResolvedValueOnce({
      productId: "product-1",
      daysUntilStockout: null,
      highRisk: false,
      salesPerDay: 0,
      currentQuantity: 5,
      windowDays: 7,
    });
    const createdAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000); // 40 days ago -> stale_30
    fakeDb = createFakeDb([
      [{ id: "product-1", priceJpy: 10000, costJpy: 10000, shippingCostUsdCents: null, targetMarginBasisPoints: null, createdAt }],
      [{ intlShippingJpy: null, markupBps: null }],
    ]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/dynamic-price"));

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body!);
    expect(body.marginBaselineSource).toBe("tenant_history");
    // baseline 0.2 - 0.03 (stale_30 discount) = 0.17, always below the platform default (0.3)
    // the un-personalized fallback would have used.
    expect(getTenantMarginHistoryMock).toHaveBeenCalledWith(fakeDb, TENANT_A, 0.0067);
  });

  it("GET /admin/products/{id}/dynamic-price respects a tenant's own explicitly configured default margin over the learned one", async () => {
    fakeDb = createFakeDb([
      [{ id: "product-1", priceJpy: 10000, costJpy: 10000, shippingCostUsdCents: null, targetMarginBasisPoints: null, createdAt: new Date() }],
      [{ intlShippingJpy: null, markupBps: 4000 }], // tenant explicitly set 40%
    ]);

    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/dynamic-price"));

    expect(res.statusCode).toBe(200);
    expect(getTenantMarginHistoryMock).not.toHaveBeenCalled();
    expect(JSON.parse(res.body!).marginBaselineSource).toBeNull();
  });

  it("GET /admin/products/{id}/dynamic-price returns 404 for a product that doesn't exist", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("GET", "/admin/products/missing/dynamic-price"));
    expect(res.statusCode).toBe(404);
  });

  describe("POST /admin/products/{id}/apply-dynamic-price", () => {
    it("returns 404 for a product that doesn't exist", async () => {
      fakeDb = createFakeDb([[]]);
      const res = await callHandler(makeEvent("POST", "/admin/products/missing/apply-dynamic-price"));
      expect(res.statusCode).toBe(404);
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it("returns 409 when the product has no published eBay listing", async () => {
      fakeDb = createFakeDb([[{ id: "product-1", priceJpy: 10000 }], [{ status: "pending_approval", externalId: null }]]);
      const res = await callHandler(makeEvent("POST", "/admin/products/product-1/apply-dynamic-price"));
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body!)).toEqual({ error: "not_published_to_ebay" });
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    describe("with the shop's price settings", () => {
      // What is left of a 9,800 yen BASE sale is the basis: no purchase price is needed.
      const policy = {
        ebayFees: [{ label: "落札手数料", rateBps: 1325, fixedUsdCents: 40 }],
        payoutFxSpreadBps: 200,
        costBasis: "base_price",
        baseFeeRateBps: 0,
        baseFeeFixedJpy: 0,
        minimumProfitJpy: 500,
        targetMarkupBps: 1000,
        confirmedAt: "2026-12-14T00:00:00.000Z",
      };
      const fx = () => ({ usdPerJpy: 1 / 150, rateDate: new Date().toISOString().slice(0, 10), fetchedAt: new Date() });
      const product = { id: "product-1", priceJpy: 9800, costJpy: null, shippingCostUsdCents: null, targetMarginBasisPoints: null, createdAt: new Date() };
      const db = () => createFakeDb([[product], [{ status: "published", externalId: "ext-1" }], [{ id: "draft-1", suggestedPriceUsd: null }]]);
      const apply = (body?: unknown) => callHandler(makeEvent("POST", "/admin/products/product-1/apply-dynamic-price", {}, body));

      afterEach(() => {
        getProfitPolicyMock.mockReset().mockResolvedValue(null);
        getFxQuoteMock.mockReset().mockResolvedValue(null);
      });

      it("sends the price those settings give, the same one the screen shows", async () => {
        getProfitPolicyMock.mockResolvedValue(policy);
        getFxQuoteMock.mockResolvedValue(fx());
        fakeDb = createFakeDb([[product], [{ lastSyncedPriceUsdCents: 7000, repricedUsdCents: null, pausedReason: null }]]);
        const shown = JSON.parse((await callHandler(makeEvent("GET", "/admin/products/product-1/profit-preview"))).body!);
        expect(shown.ok).toBe(true);

        fakeDb = db();
        const res = await apply({ shownUsdCents: shown.targetUsdCents });
        expect(res.statusCode).toBe(202);
        expect(JSON.parse(res.body!)).toEqual({ status: "update_queued", priceUsd: shown.targetUsdCents / 100 });
        expect(shown.targetUsdCents).toBeGreaterThan(shown.floorUsdCents);
        expect(enqueueMock).toHaveBeenCalledTimes(1);
      });

      it("sends nothing when the price is no longer the one that was shown", async () => {
        getProfitPolicyMock.mockResolvedValue(policy);
        getFxQuoteMock.mockResolvedValue(fx());
        fakeDb = db();
        const res = await apply({ shownUsdCents: 1 });
        expect(res.statusCode).toBe(409);
        expect(JSON.parse(res.body!)).toMatchObject({ error: "price_moved", message: expect.stringMatching(/\$\d+\.\d{2}/) });
        expect(enqueueMock).not.toHaveBeenCalled();
        expect((fakeDb as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
      });

      it("sends the seller's own price, but never one under the lowest profit", async () => {
        getProfitPolicyMock.mockResolvedValue(policy);
        getFxQuoteMock.mockResolvedValue(fx());
        fakeDb = db();
        expect(JSON.parse((await apply({ ownUsdCents: 20000 })).body!)).toEqual({ status: "update_queued", priceUsd: 200 });
        expect(enqueueMock).toHaveBeenCalledTimes(1);
        enqueueMock.mockClear();
        fakeDb = db();
        const low = await apply({ ownUsdCents: 100 });
        expect([low.statusCode, JSON.parse(low.body!)]).toEqual([409, { error: "price_below_floor", message: expect.stringMatching(/\$\d+\.\d{2} より安く/) }]);
        for (const ownUsdCents of [0, -5, 10.5, "200", null, 1e12]) {
          fakeDb = db();
          expect((await apply({ ownUsdCents })).statusCode, String(ownUsdCents)).toBe(400);
        }
        expect(enqueueMock).not.toHaveBeenCalled();
      });

      it("takes the seller's own price from a shop without settings or purchase price", async () => {
        fakeDb = db();
        expect((await apply()).statusCode).toBe(409); // nothing to calculate from
        fakeDb = db();
        expect(JSON.parse((await apply({ ownUsdCents: 8050 })).body!)).toEqual({ status: "update_queued", priceUsd: 80.5 });
      });

      it("says why when the settings cannot give a price, instead of falling back to a guess", async () => {
        getProfitPolicyMock.mockResolvedValue(policy);
        getFxQuoteMock.mockResolvedValue(null);
        fakeDb = createFakeDb([[{ ...product, costJpy: 5000 }], [{ status: "published", externalId: "ext-1" }], [{ id: "draft-1", suggestedPriceUsd: null }]]);
        const res = await apply();
        expect(res.statusCode).toBe(409);
        expect(JSON.parse(res.body!)).toMatchObject({ error: "price_undecided", message: expect.stringContaining("為替") });
        expect(enqueueMock).not.toHaveBeenCalled();
      });
    });

    it("returns 404 when the product has no AI draft yet", async () => {
      fakeDb = createFakeDb([[{ id: "product-1", priceJpy: 10000 }], [{ status: "published", externalId: "ext-1" }], []]);
      const res = await callHandler(makeEvent("POST", "/admin/products/product-1/apply-dynamic-price"));
      expect(res.statusCode).toBe(404);
      expect(JSON.parse(res.body!)).toMatchObject({ error: "no_draft_for_product", message: expect.stringContaining("eBay の画面") });
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it("writes the recommended price onto the draft, enqueues ebay_update, and records an audit log entry", async () => {
      fakeDb = createFakeDb([
        [{ id: "product-1", priceJpy: 10000, costJpy: 10000, shippingCostUsdCents: null, targetMarginBasisPoints: null, createdAt: new Date() }],
        [{ status: "published", externalId: "ext-1" }],
        [{ id: "draft-1", suggestedPriceUsd: null }],
        [{ intlShippingJpy: null, markupBps: null }], // tenant pricing defaults -- none set
      ]);

      const res = await callHandler(makeEvent("POST", "/admin/products/product-1/apply-dynamic-price"));

      expect(res.statusCode).toBe(202);
      // costUsd = 67; P = (67*1.3 + 0 + 0.40) / 0.85 ≈ 102.94
      expect(JSON.parse(res.body!)).toMatchObject({ status: "update_queued", priceUsd: 102.94 });
      expect((fakeDb as { update: ReturnType<typeof vi.fn> }).update).toHaveBeenCalledWith(expect.anything());
      expect(enqueueMock).toHaveBeenCalledWith(
        "ebay-sync-url",
        { type: "ebay_update", tenantId: TENANT_A, productId: "product-1" },
        `${TENANT_A}:ebay-update:product-1:apply-price-10294`,
      );
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({
          actor: "admin@example.com",
          action: "dynamic_price_applied",
          entityId: "product-1",
          before: { suggestedPriceUsd: null },
          after: { suggestedPriceUsd: 10294 },
        }),
      );
    });
  });

  it("POST /admin/products/{id}/pricing-config persists the shipping/margin overrides", async () => {
    fakeDb = createFakeDb([[{ id: "product-1" }]]);
    const res = await callHandler(
      makeEvent("POST", "/admin/products/product-1/pricing-config", {}, { shippingCostUsd: 15, targetMarginRatio: 0.5 }),
    );

    expect(res.statusCode).toBe(200);
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "pricing_config_updated",
        entityId: "product-1",
        after: { shippingCostUsdCents: 1500, targetMarginBasisPoints: 5000 },
      }),
    );
  });

  it("POST /admin/products/{id}/pricing-config clears an override back to the platform default with null", async () => {
    fakeDb = createFakeDb([[{ id: "product-1" }]]);
    await callHandler(makeEvent("POST", "/admin/products/product-1/pricing-config", {}, { shippingCostUsd: null }));

    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ after: { shippingCostUsdCents: null } }),
    );
  });

  it("GET /admin/products/{id}/sync-trace returns the merged event/audit/error timeline for a product", async () => {
    traceSyncHistoryMock.mockResolvedValueOnce({
      productId: "product-1",
      entries: [
        { source: "inventory_event", occurredAt: new Date("2026-09-05T10:00:00Z"), summary: "ebay sale: -1 units [applied]", detail: {} },
      ],
    });
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/sync-trace"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({ productId: "product-1", entries: [{ source: "inventory_event" }] });
    expect(traceSyncHistoryMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "product-1", undefined);
  });

  it("GET /admin/products/{id}/sync-trace passes through a custom limit", async () => {
    await callHandler(makeEvent("GET", "/admin/products/product-1/sync-trace", { limit: "20" }));
    expect(traceSyncHistoryMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "product-1", 20);
  });

  it("GET /admin/products/{id}/reconstruct-inventory previews drift without writing anything", async () => {
    reconstructInventoryMock.mockResolvedValueOnce({
      reconstructedQuantity: 3,
      currentQuantity: 10,
      drifted: true,
      eventsReplayed: 2,
    });
    const res = await callHandler(makeEvent("GET", "/admin/products/product-1/reconstruct-inventory"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({ reconstructedQuantity: 3, currentQuantity: 10, drifted: true });
    expect(applyReconstructedInventoryMock).not.toHaveBeenCalled();
  });

  it("POST /admin/products/{id}/reconstruct-inventory applies drift and records an audit log entry", async () => {
    applyReconstructedInventoryMock.mockResolvedValueOnce({
      reconstructedQuantity: 3,
      currentQuantity: 10,
      drifted: true,
      eventsReplayed: 2,
      applied: true,
    });
    fakeDb = createFakeDb([[]]); // no eBay listing
    const res = await callHandler(makeEvent("POST", "/admin/products/product-1/reconstruct-inventory", {}, {}));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({ applied: true, reconstructedQuantity: 3 });
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ action: "inventory_reconstructed", entityId: "product-1" }),
    );
  });

  it("POST /admin/products/{id}/reconstruct-inventory tells a live eBay listing the new number, and only a live one", async () => {
    const applied = { known: true, reconstructedQuantity: 3, currentQuantity: 10, drifted: true, eventsReplayed: 2, applied: true };
    const sent = () => enqueueMock.mock.calls.filter(([, message]) => (message as { type?: string }).type === "ebay_update");
    applyReconstructedInventoryMock.mockResolvedValueOnce(applied);
    fakeDb = createFakeDb([[{ status: "ended", externalId: "1" }]]);
    await callHandler(makeEvent("POST", "/admin/products/product-1/reconstruct-inventory", {}, {}));
    expect(sent()).toHaveLength(0);

    applyReconstructedInventoryMock.mockResolvedValueOnce(applied);
    fakeDb = createFakeDb([[{ status: "published", externalId: "1" }]]);
    await callHandler(makeEvent("POST", "/admin/products/product-1/reconstruct-inventory", {}, {}));
    expect(sent()).toHaveLength(1);
    expect(sent()[0]![1]).toMatchObject({ type: "ebay_update", productId: "product-1" });
  });

  it("POST /admin/products/{id}/reconstruct-inventory records no audit log when there was no drift to apply", async () => {
    applyReconstructedInventoryMock.mockResolvedValueOnce({
      reconstructedQuantity: 3,
      currentQuantity: 3,
      drifted: false,
      eventsReplayed: 1,
      applied: false,
    });
    const res = await callHandler(makeEvent("POST", "/admin/products/product-1/reconstruct-inventory", {}, {}));
    expect(res.statusCode).toBe(200);
    expect(recordAuditLogMock).not.toHaveBeenCalled();
  });

  it("POST /admin/products/{id}/reconstruct-inventory resolves the product's open inventory_drift errors once applied", async () => {
    applyReconstructedInventoryMock.mockResolvedValueOnce({
      reconstructedQuantity: 3,
      currentQuantity: 10,
      drifted: true,
      eventsReplayed: 2,
      applied: true,
    });
    const updateMock = vi.fn(() => ({ set: () => ({ where: async () => undefined }) }));
    fakeDb = { ...createFakeDb([[]]), update: updateMock };
    await callHandler(makeEvent("POST", "/admin/products/product-1/reconstruct-inventory", {}, {}));
    expect(updateMock).toHaveBeenCalled();
  });

  it("POST /admin/products/{id}/reconstruct-inventory does not touch sync_errors when there was no drift", async () => {
    applyReconstructedInventoryMock.mockResolvedValueOnce({
      reconstructedQuantity: 3,
      currentQuantity: 3,
      drifted: false,
      eventsReplayed: 1,
      applied: false,
    });
    const updateMock = vi.fn(() => ({ set: () => ({ where: async () => undefined }) }));
    fakeDb = { ...createFakeDb([]), update: updateMock };
    await callHandler(makeEvent("POST", "/admin/products/product-1/reconstruct-inventory", {}, {}));
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("GET /admin/ebay/required-aspects returns eBay's real required aspects for a category", async () => {
    getRequiredItemAspectsMock.mockResolvedValueOnce(["Brand", "Type"]);
    const res = await callHandler(makeEvent("GET", "/admin/ebay/required-aspects", { categoryId: "262003" }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ categoryId: "262003", requiredAspects: ["Brand", "Type"] });
    expect(getRequiredItemAspectsMock).toHaveBeenCalledWith("app-token", "262003");
  });

  it("GET /admin/ebay/required-aspects returns 400 without a categoryId", async () => {
    const res = await callHandler(makeEvent("GET", "/admin/ebay/required-aspects"));
    expect(res.statusCode).toBe(400);
  });

  it("GET /admin/products/{id}/preflight-check returns 404 when no draft exists", async () => {
    fakeDb = createFakeDb([[]]);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1/preflight-check"));
    expect(res.statusCode).toBe(404);
  });

  it("GET /admin/products/{id}/preflight-check reports missing required aspects before approval", async () => {
    fakeDb = createFakeDb([
      [{ id: "draft-1", categoryCandidates: [{ ebayCategoryId: "262003", label: "Jewelry" }], itemSpecifics: { Brand: null, Type: "Bracelet" } }],
      [{ merchantAspects: {} }],
    ]);
    getRequiredItemAspectsMock.mockResolvedValueOnce(["Brand", "Type", "Metal"]);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1/preflight-check"));
    expect(res.statusCode).toBe(200);
    // Brand is null but eBay's own "Unbranded" fallback fills it (applyStandardAspectFallbacks),
    // so only the aspect with no correct generic fallback (Metal) should be reported missing.
    expect(JSON.parse(res.body!)).toMatchObject({ categoryId: "262003", missingAspects: ["Metal"] });
  });

  it("GET /admin/products/{id}/preflight-check returns no missing aspects once everything required is present", async () => {
    fakeDb = createFakeDb([
      [{ id: "draft-1", categoryCandidates: [{ ebayCategoryId: "262003", label: "Jewelry" }], itemSpecifics: { Brand: "Tiffany", Type: "Bracelet" } }],
      [{ merchantAspects: {} }],
    ]);
    getRequiredItemAspectsMock.mockResolvedValueOnce(["Brand", "Type"]);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1/preflight-check"));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({ categoryId: "262003", missingAspects: [] });
  });

  it("GET /admin/products/{id}/preflight-check says which conditions the category takes", async () => {
    fakeDb = createFakeDb([
      [{ id: "draft-1", categoryCandidates: [{ ebayCategoryId: "262003", label: "Jewelry" }], itemSpecifics: {}, condition: "USED_GOOD" }],
      [{ merchantAspects: {} }],
    ]);
    const answer = { status: "not_allowed", allowed: ["NEW", "USED_EXCELLENT"] };
    checkConditionMock.mockResolvedValueOnce(answer);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1/preflight-check"));
    expect(JSON.parse(res.body!).condition).toEqual(answer);
    expect(checkConditionMock).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), "262003", "USED_GOOD");
  });

  it("GET /admin/products/{id}/preflight-check counts the merchant's own item specifics, like publish does", async () => {
    fakeDb = createFakeDb([
      [{ id: "draft-1", categoryCandidates: [{ ebayCategoryId: "262003", label: "Jewelry" }], itemSpecifics: { Type: "Bracelet" } }],
      [{ merchantAspects: { Metal: "Sterling Silver" } }],
    ]);
    getRequiredItemAspectsMock.mockResolvedValueOnce(["Brand", "Type", "Metal"]);
    const res = await callHandler(makeEvent("GET", "/admin/products/p1/preflight-check"));
    expect(JSON.parse(res.body!)).toMatchObject({ categoryId: "262003", missingAspects: [] });
  });

  it("GET /admin/ebay/category-suggestions returns eBay's real category suggestions", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("GET", "/admin/ebay/category-suggestions", { q: "silver bracelet" }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ suggestions: [{ ebayCategoryId: "10364", label: "Bracelets" }] });
    expect(suggestCategoriesMock).toHaveBeenCalledWith("app-token", "silver bracelet");
  });

  it("GET /admin/ebay/category-suggestions returns 400 without a query", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("GET", "/admin/ebay/category-suggestions"));
    expect(res.statusCode).toBe(400);
  });

  it("returns 404 for an unknown route", async () => {
    fakeDb = createFakeDb([]);
    const res = await callHandler(makeEvent("GET", "/admin/nonexistent"));
    expect(res.statusCode).toBe(404);
  });

  describe("commercial-features round", () => {
    it("GET /admin/orders lists orders, optionally filtered by status, enriched with product info, live profit, and possible_double_sale/margin flags", async () => {
      const order = {
        id: "o1",
        productId: "p1",
        channel: "ebay",
        status: "SHIPPED",
        placedAt: new Date("2024-04-30T14:23:00.000Z"),
        profitFinalizedAt: null,
        finalizedNetProfitUsdCents: null,
        returnRequestedAt: null,
      };
      fakeDb = createFakeDb([
        [], // recentOrdersForBaseline
        [{ order, product: { id: "p1", sku: "SKU-1", title: "Product One", images: [] } }], // rows
        [{ count: 1 }], // totalRows
      ]);
      getLiveOrderProfitMock.mockReturnValue({ revenueUsdCents: 3600, costUsdCents: 2000, netProfitUsdCents: 1600, profitMarginBasisPoints: 4444 });

      const res = await callHandler(makeEvent("GET", "/admin/orders", { status: "SHIPPED" }));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed.orders).toEqual([
        expect.objectContaining({
          id: "o1",
          product: { id: "p1", sku: "SKU-1", title: "Product One", images: [] },
          profit: { finalized: false, revenueUsdCents: 3600, costUsdCents: 2000, netProfitUsdCents: 1600, profitMarginBasisPoints: 4444, costMissing: false, priceMissing: false },
          shortage: null,
          belowAverageMargin: false,
        }),
      ]);
      expect(parsed.total).toBe(1);
      expect(parsed.avgProfitMarginBasisPoints).toBeNull();
    });

    it("GET /admin/orders flags a DDP-required row via assessDdpRequirement", async () => {
      const order = {
        id: "o1",
        productId: "p1",
        channel: "ebay",
        status: "SHIPPED",
        shipToCountryCode: "US",
        salePriceUsdCents: 15_000,
        placedAt: new Date("2026-01-01T00:00:00.000Z"),
        profitFinalizedAt: null,
        finalizedNetProfitUsdCents: null,
        returnRequestedAt: null,
        ddpConfirmedAt: null,
      };
      fakeDb = createFakeDb([
        [], // recentOrdersForBaseline
        [{ order, product: { id: "p1", sku: "SKU-1", title: "Product One", images: [] } }], // rows
        [{ count: 1 }], // totalRows
      ]);
      getLiveOrderProfitMock.mockReturnValue({ revenueUsdCents: 150, costUsdCents: 100, netProfitUsdCents: 50, profitMarginBasisPoints: 3333 });

      const res = await callHandler(makeEvent("GET", "/admin/orders"));
      const parsed = JSON.parse(res.body!);
      expect(parsed.orders[0].ddp).toMatchObject({ status: "required" });
    });

    it("GET /admin/orders says of an order waiting for an item how many are missing, and nothing of a sent one of the same product", async () => {
      const order = {
        id: "o1",
        productId: "p1",
        channel: "ebay",
        status: "SHIPPED",
        placedAt: new Date(),
        profitFinalizedAt: null,
        finalizedNetProfitUsdCents: null,
        returnRequestedAt: null,
      };
      fakeDb = createFakeDb([
        [], // recentOrdersForBaseline
        [{ order, product: null }, { order: { ...order, id: "o2", status: "PAID" }, product: null }], // rows
        [{ count: 2 }], // totalRows
      ]);
      const shortage = { missing: 1, waiting: [{ id: "o2", channel: "ebay", externalOrderId: "x", quantity: 1 }] };
      openShortagesFake = new Map([["p1", shortage]]);
      getLiveOrderProfitMock.mockReturnValue({ revenueUsdCents: 3600, costUsdCents: 2000, netProfitUsdCents: 1600, profitMarginBasisPoints: 4444 });

      const res = await callHandler(makeEvent("GET", "/admin/orders"));
      const parsed = JSON.parse(res.body!);
      openShortagesFake = new Map();
      expect(parsed.orders.map((o: { shortage: unknown }) => o.shortage)).toEqual([null, shortage]);
    });

    it("GET /admin/orders returns an empty list with zero total when there are no matching orders", async () => {
      fakeDb = createFakeDb([[], [], [{ count: 0 }]]);
      const res = await callHandler(makeEvent("GET", "/admin/orders"));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed.orders).toEqual([]);
      expect(parsed.total).toBe(0);
    });

    it("GET /admin/orders?profitStatus=below_average filters and paginates server-side rather than narrowing an already-paginated page", async () => {
      // belowAverageMargin can't be pushed into SQL (it depends on a computed baseline average
      // that ignores the active filters), so this route takes a different code path for this
      // one profitStatus value: fetch every matching order, filter in memory, then paginate the
      // filtered list -- `total` must reflect the filtered count, not the unfiltered one.
      const lowMarginOrder = {
        id: "o-low",
        productId: "p1",
        channel: "ebay",
        status: "SHIPPED",
        placedAt: new Date("2024-04-30T14:23:00.000Z"),
        profitFinalizedAt: null,
        finalizedNetProfitUsdCents: null,
        returnRequestedAt: null,
      };
      const highMarginOrder = { ...lowMarginOrder, id: "o-high" };
      const baselineOrder = { ...lowMarginOrder, id: "o-baseline" };
      fakeDb = createFakeDb([
        [baselineOrder], // recentOrdersForBaseline -- drives a non-null avgProfitMarginBasisPoints
        [lowMarginOrder, highMarginOrder], // allMatching: the figures of every one, no limit
        [{ order: lowMarginOrder, product: { id: "p1", sku: "SKU-1", title: "Product One", images: [] } }], // the page
      ]);
      getLiveOrderProfitMock.mockImplementation((order: { id: string }) => {
        // The baseline (which sets the average) and "o-high" both score a high margin; only
        // "o-low" scores low enough to clear the 5pp-below-average gap.
        if (order.id === "o-low") return { revenueUsdCents: 3600, costUsdCents: 3400, netProfitUsdCents: 200, profitMarginBasisPoints: 556 };
        return { revenueUsdCents: 3600, costUsdCents: 1000, netProfitUsdCents: 2600, profitMarginBasisPoints: 7222 };
      });

      const res = await callHandler(makeEvent("GET", "/admin/orders", { profitStatus: "below_average" }));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed.orders).toHaveLength(1);
      expect(parsed.orders[0].id).toBe("o-low");
      expect(parsed.orders[0].belowAverageMargin).toBe(true);
      expect(parsed.total).toBe(1);
    });

    describe("GET /admin/orders/summary", () => {
      it("computes trailing-24h vs previous-24h KPIs, a daily trend, and a per-channel profit breakdown from real orders", async () => {
        const order = {
          id: "o1",
          channel: "ebay",
          placedAt: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2h ago -- inside last24h, not prev24h
          profitFinalizedAt: null,
          finalizedNetProfitUsdCents: null,
          returnRequestedAt: null,
          quantity: 1,
          costJpy: 1200,
          shippingCostJpy: 750,
          ebayFeeUsdCents: 230,
          paymentFeeUsdCents: 0,
        };
        fakeDb = createFakeDb([[order]]);
        getLiveOrderProfitMock.mockReturnValue({ revenueUsdCents: 3600, costUsdCents: 2180, netProfitUsdCents: 1420, profitMarginBasisPoints: 3944 });

        const res = await callHandler(makeEvent("GET", "/admin/orders/summary"));
        expect(res.statusCode).toBe(200);
        const parsed = JSON.parse(res.body!);
        // usdPerJpy is the test suite's fixed 0.0067 (fetchFxRateMock's default) -- these are
        // exact usdCentsToJpy(cents) = round(cents/100/0.0067) conversions.
        expect(parsed.kpi.orderCount).toEqual({ value: 1, deltaPct: null }); // previous window has 0 orders
        expect(parsed.kpi.revenueJpy).toEqual({ value: 5373, deltaPct: null });
        expect(parsed.kpi.ebayRevenueJpy).toEqual({ value: 5373, deltaPct: null });
        expect(parsed.kpi.netProfitJpy).toEqual({ value: 2119, deltaPct: null });
        expect(parsed.kpi.returnCount).toEqual({ value: 0, deltaAbs: 0 });
        expect(parsed.trend).toHaveLength(30);
        expect(parsed.trend.reduce((sum: number, d: { orderCount: number }) => sum + d.orderCount, 0)).toBe(1);
        expect(parsed.channelBreakdown.ebay).toEqual({ revenueJpy: 5373, costJpy: 1200, feesJpy: 343, shippingJpy: 750, profitJpy: 2119 });
        expect(parsed.channelBreakdown.base).toEqual({ revenueJpy: 0, costJpy: 0, feesJpy: 0, shippingJpy: 0, profitJpy: 0 });
      });

      it("accepts a custom ?days= window", async () => {
        fakeDb = createFakeDb([[]]);
        const res = await callHandler(makeEvent("GET", "/admin/orders/summary", { days: "7" }));
        const parsed = JSON.parse(res.body!);
        expect(parsed.days).toBe(7);
        expect(parsed.trend).toHaveLength(7);
      });
    });

    describe("GET /admin/analytics/summary", () => {
      it("returns zeroed KPIs, an empty category/heatmap, and no insights when there's no data", async () => {
        fakeDb = createFakeDb([[], [], [], [{ total: 0 }], []]);
        const res = await callHandler(makeEvent("GET", "/admin/analytics/summary"));
        expect(res.statusCode).toBe(200);
        const parsed = JSON.parse(res.body!);
        expect(parsed.kpi.monthlyRevenueJpy).toEqual({ value: 0, deltaPct: 0 });
        expect(parsed.kpi.ebayListingConversionRate).toEqual({ value: null, deltaPct: null });
        expect(parsed.kpi.turnoverRate).toEqual({ value: null, deltaPct: null });
        expect(parsed.kpi.syncSuccessRate).toEqual({ value: 100, deltaPct: null });
        expect(parsed.kpi.aiDraftApprovalRate).toEqual({ value: null, deltaPct: null });
        expect(parsed.trend).toHaveLength(30);
        expect(parsed.channelByMonth).toHaveLength(4);
        expect(parsed.categoryRevenue).toEqual([]);
        expect(parsed.turnoverHeatmap.weeks).toHaveLength(8);
        expect(parsed.turnoverHeatmap.categories).toEqual([]);
        expect(parsed.funnel).toEqual({ generated: 0, published: 0, ordered: 0 });
        expect(parsed.insights).toEqual([]);
      });

      it("computes real category revenue (via the AI draft category proxy), a profit waterfall, and a turnover-rate approximation from real orders", async () => {
        const order = {
          id: "o1",
          productId: "p1",
          channel: "ebay",
          placedAt: new Date(),
          quantity: 2,
          profitFinalizedAt: null,
          finalizedNetProfitUsdCents: null,
          costJpy: 1000,
          shippingCostJpy: 500,
          ebayFeeUsdCents: 200,
          paymentFeeUsdCents: 50,
        };
        fakeDb = createFakeDb([
          [order], // relevantOrders
          [], // draftsInRange
          [], // approvalLogs
          [{ total: 10 }], // inventoryTotalRows
          [], // syncErrorsInRange
          [{ productId: "p1", categoryCandidates: [{ ebayCategoryId: "1", label: "ホビー" }], createdAt: new Date() }], // productDraftsForCategory
        ]);
        getLiveOrderProfitMock.mockReturnValue({ revenueUsdCents: 3600, costUsdCents: 1750, netProfitUsdCents: 1350, profitMarginBasisPoints: 3750 });
        countChannelListingsByStatusMock.mockResolvedValueOnce(5); // ebayPublishedCount

        const res = await callHandler(makeEvent("GET", "/admin/analytics/summary"));
        expect(res.statusCode).toBe(200);
        const parsed = JSON.parse(res.body!);
        // usdPerJpy is the fixed test-suite default (0.0067) -- usdCentsToJpy(cents) = round(cents/100/0.0067).
        expect(parsed.categoryRevenue).toEqual([{ category: "ホビー", revenueJpy: 5373 }]);
        expect(parsed.profitWaterfall).toEqual({ revenueJpy: 5373, costJpy: 2000, feesJpy: 373, shippingJpy: 500, profitJpy: 2015 });
        expect(parsed.kpi.turnoverRate.value).toBe(0.2); // 2 units sold / 10 in stock
        expect(parsed.kpi.ebayListingConversionRate.value).toBeCloseTo(20, 0); // 1 ebay order / 5 published listings
        expect(parsed.turnoverHeatmap.categories).toEqual(["ホビー"]);
      });
    });

    describe("GET /admin/analytics/products", () => {
      it("ranks products by revenue by default, with a real turnover-rate approximation", async () => {
        const order = { id: "o1", productId: "p1", channel: "ebay", placedAt: new Date(), quantity: 3, profitFinalizedAt: null, finalizedNetProfitUsdCents: null };
        fakeDb = createFakeDb([[order], [{ id: "p1", sku: "SKU-1", title: "Product One", images: [] }], [{ productId: "p1", quantity: 15 }]]);
        getLiveOrderProfitMock.mockReturnValue({ revenueUsdCents: 3600, costUsdCents: 2000, netProfitUsdCents: 1600, profitMarginBasisPoints: 4444 });

        const res = await callHandler(makeEvent("GET", "/admin/analytics/products"));
        expect(res.statusCode).toBe(200);
        const parsed = JSON.parse(res.body!);
        expect(parsed.products).toEqual([
          expect.objectContaining({ productId: "p1", title: "Product One", sku: "SKU-1", orderCount: 1, turnoverRate: 0.2 }),
        ]);
      });

      it("returns an empty ranking when there are no orders in the window", async () => {
        fakeDb = createFakeDb([[]]);
        const res = await callHandler(makeEvent("GET", "/admin/analytics/products"));
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body!).products).toEqual([]);
      });
    });

    describe("a cancelled order is not a sale", () => {
      // The day of the month never matters here: both are placed now.
      const sold = { id: "sold", productId: "p1", channel: "base", status: "PAID", placedAt: new Date(), quantity: 2, costJpy: 1000, profitFinalizedAt: null, finalizedNetProfitUsdCents: null, returnRequestedAt: null };
      const cancelled = { ...sold, id: "cancelled", status: "CANCELLED", quantity: 5 };
      beforeEach(() => {
        getLiveOrderProfitMock.mockReset().mockReturnValue({ revenueUsdCents: 6700, costUsdCents: 1340, netProfitUsdCents: 5360, profitMarginBasisPoints: 8000 });
      });
      const get = async (path: string, query?: Record<string, string>) => JSON.parse((await callHandler(makeEvent("GET", path, query))).body!);

      it("on the home screen", async () => {
        fakeDb = createFakeDb([[sold, cancelled]]);
        const home = await get("/admin/dashboard/summary");
        expect(home.currentMonth).toMatchObject({ revenueUsdCents: 6700, netProfitUsdCents: 5360, orderCount: 1, ordersByChannel: { base: 1 } });
        expect(home.trend.reduce((s: number, d: { channelRevenueUsdCents: { base?: number } }) => s + (d.channelRevenueUsdCents.base ?? 0), 0)).toBe(6700);
      });

      it("in the orders page's figures, whose cost counts every unit sold", async () => {
        fakeDb = createFakeDb([[sold, cancelled]]);
        const res = await get("/admin/orders/summary");
        expect(res.kpi.orderCount.value).toBe(1);
        expect(res.kpi.revenueJpy.value).toBe(10000);
        expect(res.channelBreakdown.base).toMatchObject({ revenueJpy: 10000, costJpy: 2000, profitJpy: 8000 });
      });

      it("in the analytics", async () => {
        fakeDb = createFakeDb([[sold, cancelled], [], [], [{ total: 10 }], [], []]);
        const res = await get("/admin/analytics/summary");
        expect(res.kpi.monthlyRevenueJpy.value).toBe(10000);
        expect(res.kpi.turnoverRate.value).toBe(0.2);
        expect(res.profitWaterfall).toMatchObject({ revenueJpy: 10000, costJpy: 2000, profitJpy: 8000 });
        fakeDb = createFakeDb([[sold, cancelled], [], []]);
        expect((await get("/admin/analytics/products")).products).toEqual([expect.objectContaining({ orderCount: 1 })]);
      });

      it("in the average margin, nor has it one of its own", async () => {
        fakeDb = createFakeDb([[cancelled], [{ order: { ...cancelled, profitFinalizedAt: new Date(), finalizedNetProfitUsdCents: 900 }, product: null }], [{ count: 1 }]]);
        const res = await get("/admin/orders");
        expect(res.avgProfitMarginBasisPoints).toBeNull();
        expect(res.orders[0].profit).toMatchObject({ revenueUsdCents: 6700, netProfitUsdCents: 0, costUsdCents: 0, profitMarginBasisPoints: null });
      });
    });

    it("GET /admin/products/{id}/orders lists that product's orders", async () => {
      listOrdersForProductMock.mockResolvedValueOnce([{ id: "o1" }]);
      const res = await callHandler(makeEvent("GET", "/admin/products/p1/orders"));
      expect(res.statusCode).toBe(200);
      expect(listOrdersForProductMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, "p1");
    });

    it("GET /admin/orders/{id}/profit returns a finalized snapshot when already finalized", async () => {
      fakeDb = createFakeDb([[{ id: "o1", profitFinalizedAt: new Date("2026-01-01"), finalizedNetProfitUsdCents: 500 }]]);
      const res = await callHandler(makeEvent("GET", "/admin/orders/o1/profit"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toMatchObject({ finalized: true, netProfitUsdCents: 500 });
      expect(getLiveOrderProfitMock).not.toHaveBeenCalled();
    });

    it("GET /admin/orders/{id}/profit computes live profit when not yet finalized", async () => {
      fakeDb = createFakeDb([[{ id: "o1", profitFinalizedAt: null }]]);
      getLiveOrderProfitMock.mockReturnValueOnce({ revenueUsdCents: 5000, costUsdCents: 4000, netProfitUsdCents: 1000, profitMarginBasisPoints: 2000 });
      const res = await callHandler(makeEvent("GET", "/admin/orders/o1/profit"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toMatchObject({ finalized: false, netProfitUsdCents: 1000 });
    });

    it("POST /admin/orders/{id}/status applies a valid transition", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({ id: "o1", status: "PAID" });
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "PAID" }));
      expect(res.statusCode).toBe(200);
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: "order_status_changed", entityId: "o1" }),
      );
    });

    it("POST /admin/orders/{id}/status returns 400 for an unrecognized status value", async () => {
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "NOT_A_REAL_STATUS" }));
      expect(res.statusCode).toBe(400);
      expect(transitionOrderStatusMock).not.toHaveBeenCalled();
    });

    it("POST /admin/orders/{id}/status returns 409 for an illegal transition", async () => {
      transitionOrderStatusMock.mockRejectedValueOnce(new InvalidOrderTransitionErrorFake("bad transition"));
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED" }));
      expect(res.statusCode).toBe(409);
    });

    it("POST /admin/orders/{id}/status returns 409 when the order's status changed concurrently", async () => {
      transitionOrderStatusMock.mockRejectedValueOnce(new OrderStatusConflictErrorFake("order o1 was no longer in status PAID"));
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED" }));
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body!)).toMatchObject({ error: "status_conflict" });
    });

    it("POST /admin/orders/{id}/status returns 400 when transitionOrderStatus requires DDP confirmation", async () => {
      transitionOrderStatusMock.mockRejectedValueOnce(
        new DdpConfirmationRequiredErrorFake("米国向け・単価$2,500未満のため、eBayのDDP義務化の対象です。"),
      );
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED" }));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!)).toMatchObject({ error: "ddp_confirmation_required" });
    });

    it("POST /admin/orders/{id}/status passes ddpConfirmed through to transitionOrderStatus", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({ id: "o1", status: "SHIPPED", channel: "ebay", ddpConfirmedAt: new Date() });
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED", ddpConfirmed: true }));
      expect(res.statusCode).toBe(200);
      expect(transitionOrderStatusMock).toHaveBeenCalledWith(
        fakeDb,
        TENANT_A,
        "o1",
        "SHIPPED",
        expect.objectContaining({ ddpConfirmed: true }),
      );
    });

    it("POST /admin/orders/{id}/status pushes tracking info to eBay when marking an eBay order SHIPPED with tracking details", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({
        id: "o1",
        status: "SHIPPED",
        channel: "ebay",
        externalOrderId: "ext-order-1",
        ebayLineItemId: "li-1",
        quantity: 2,
        productId: "product-1",
        trackingNumber: "1234567890",
        shippingCarrierCode: "Japan Post",
      });

      const res = await callHandler(
        makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED", trackingNumber: "1234567890", shippingCarrierCode: "Japan Post" }),
      );

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).ebayTrackingSyncStatus).toBe("synced");
      expect(transitionOrderStatusMock).toHaveBeenCalledWith(
        fakeDb,
        TENANT_A,
        "o1",
        "SHIPPED",
        expect.objectContaining({ extra: expect.objectContaining({ trackingNumber: "1234567890", shippingCarrierCode: "Japan Post" }) }),
      );
      expect(createShippingFulfillmentMock).toHaveBeenCalledWith("token", "ext-order-1", "li-1", 2, "1234567890", "Japan Post");
      expect(markEbayTrackingSyncedMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "o1");
      // Created up front, before the eBay call, so a failure always has a job to record its
      // sync_errors row against (see the next test) -- and marked completed immediately once
      // this first, synchronous attempt itself succeeds, so it never shows as a stray
      // "pending" outbox job for an order that's already fully synced.
      expect(insertSyncJobMock).toHaveBeenCalledWith(fakeDb, {
        tenantId: TENANT_A,
        type: "ebay_tracking_upload",
        idempotencyKey: `${TENANT_A}:ebay-tracking-upload:o1`,
        productId: "product-1",
        payload: { type: "ebay_tracking_upload", tenantId: TENANT_A, orderId: "o1" },
      });
      expect(markSyncJobCompletedMock).toHaveBeenCalledWith(fakeDb, "job-1");
      expect(markSyncJobFailedMock).not.toHaveBeenCalled();
      expect(recordSyncErrorMock).not.toHaveBeenCalled();
    });

    it("POST /admin/orders/{id}/status records a sync_error with a retryable jobId (but still succeeds) when the eBay push itself fails", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({
        id: "o1",
        status: "SHIPPED",
        channel: "ebay",
        externalOrderId: "ext-order-1",
        ebayLineItemId: "li-1",
        quantity: 1,
        productId: "product-1",
        trackingNumber: "123",
        shippingCarrierCode: "Japan Post",
      });
      createShippingFulfillmentMock.mockRejectedValueOnce(new Error("eBay rejected the request"));

      const res = await callHandler(
        makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED", trackingNumber: "123", shippingCarrierCode: "Japan Post" }),
      );

      expect(res.statusCode).toBe(200);
      // Not a refusal from eBay: the queue sends it again without the seller doing anything.
      expect(JSON.parse(res.body!).ebayTrackingSyncStatus).toBe("retrying");
      expect(enqueueMock).toHaveBeenCalledWith(expect.anything(), { type: "ebay_tracking_upload", tenantId: TENANT_A, orderId: "o1", productId: "product-1" }, expect.stringContaining("o1"));
      // jobId is the whole point of this fix: without it, POST /admin/sync-errors/{id}/retry
      // (which requires one) could never pick a failed tracking upload back up at all.
      expect(recordSyncErrorMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ tenantId: TENANT_A, jobId: "job-1", channel: "ebay", errorCode: "ebay_tracking_sync_failed" }),
      );
      expect(markSyncJobFailedMock).toHaveBeenCalledWith(fakeDb, "job-1", 0);
      expect(markSyncJobCompletedMock).not.toHaveBeenCalled();
      expect(markEbayTrackingSyncedMock).not.toHaveBeenCalled();
    });

    describe("POST /admin/orders/{id}/tracking", () => {
      const shipped = { id: "o1", status: "SHIPPED", channel: "ebay", externalOrderId: "ext-order-1", ebayLineItemId: "li-1", quantity: 1, productId: "product-1", trackingNumber: "EN 123-JP", shippingCarrierCode: "JapanPost" };
      const send = (body: unknown) => callHandler(makeEvent("POST", "/admin/orders/o1/tracking", {}, body));
      beforeEach(() => {
        enqueueMock.mockClear();
        resolveTrackingErrorsMock.mockClear();
        hasShippingFulfillmentMock.mockReset().mockResolvedValue(false);
        setEbayOrderTrackingMock.mockReset().mockResolvedValue(shipped);
      });

      it("saves eBay's carrier code and sends the corrected number, clearing the earlier error", async () => {
        insertSyncJobMock.mockResolvedValueOnce({ id: "job-1", attempts: 1 });
        const res = await send({ trackingNumber: " EN 123-JP ", shippingCarrierCode: "Japan Post" });
        expect(JSON.parse(res.body!)).toEqual({ ebayTrackingSyncStatus: "synced" });
        expect(setEbayOrderTrackingMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "o1", { trackingNumber: "EN 123-JP", shippingCarrierCode: "JapanPost" });
        expect(createShippingFulfillmentMock).toHaveBeenCalledWith("token", "ext-order-1", "li-1", 1, "EN 123-JP", "JapanPost");
        expect(resolveTrackingErrorsMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "job-1");
      });

      it("does not register it twice when the earlier attempt had reached eBay", async () => {
        insertSyncJobMock.mockResolvedValueOnce({ id: "job-1", attempts: 1 });
        hasShippingFulfillmentMock.mockResolvedValueOnce(true);
        expect(JSON.parse((await send({ trackingNumber: "EN123JP", shippingCarrierCode: "JapanPost" })).body!).ebayTrackingSyncStatus).toBe("synced");
        expect(createShippingFulfillmentMock).not.toHaveBeenCalled();
      });

      it("leaves a refused number to the seller", async () => {
        createShippingFulfillmentMock.mockRejectedValueOnce(new EbayApiError(400, "Invalid shipment tracking number or carrier"));
        expect(JSON.parse((await send({ trackingNumber: "1", shippingCarrierCode: "Other" })).body!).ebayTrackingSyncStatus).toBe("failed");
        expect(enqueueMock).not.toHaveBeenCalled();
      });

      it("takes only a usable number with a carrier, on an order eBay has none for", async () => {
        expect((await send({ trackingNumber: "なし", shippingCarrierCode: "JapanPost" })).statusCode).toBe(400);
        expect((await send({ trackingNumber: "EN1", shippingCarrierCode: "" })).statusCode).toBe(400);
        expect((await send({ trackingNumber: 5 })).statusCode).toBe(400);
        expect(setEbayOrderTrackingMock).not.toHaveBeenCalled();
        setEbayOrderTrackingMock.mockResolvedValueOnce(undefined);
        expect((await send({ trackingNumber: "EN1", shippingCarrierCode: "Other" })).statusCode).toBe(409);
        expect(createShippingFulfillmentMock).not.toHaveBeenCalled();
      });
    });

    it("POST /admin/orders/{id}/status never re-registers a shipment with eBay a second time once it's already synced", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({
        id: "o1",
        status: "SHIPPED",
        channel: "ebay",
        externalOrderId: "ext-order-1",
        ebayLineItemId: "li-1",
        quantity: 1,
        productId: "product-1",
        trackingNumber: "123",
        shippingCarrierCode: "Japan Post",
        // Set by an earlier attempt -- e.g. a prior SHIPPED transition request that actually
        // succeeded against eBay. A second request reaching this same code path (a retried
        // client call, a duplicate submit) must never call createShippingFulfillment again,
        // which would register a brand new fulfillment record rather than updating one.
        ebayTrackingSyncedAt: new Date(),
      });

      const res = await callHandler(
        makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED", trackingNumber: "123", shippingCarrierCode: "Japan Post" }),
      );

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).ebayTrackingSyncStatus).toBe("synced");
      expect(createShippingFulfillmentMock).not.toHaveBeenCalled();
      expect(insertSyncJobMock).not.toHaveBeenCalled();
    });

    it("POST /admin/orders/{id}/status skips the eBay push for a BASE order, even when marked SHIPPED", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({ id: "o1", status: "SHIPPED", channel: "base", externalOrderId: "base-order-1" });

      const res = await callHandler(
        makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED", trackingNumber: "123", shippingCarrierCode: "Yamato" }),
      );

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).ebayTrackingSyncStatus).toBe("skipped");
      expect(createShippingFulfillmentMock).not.toHaveBeenCalled();
    });

    it("POST /admin/orders/{id}/status does not write to the buyer again for another product of the same parcel", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({ id: "o2", status: "SHIPPED", channel: "base", externalOrderId: "base-order-1", productId: "product-2", buyerEmail: "buyer@example.com" });
      const res = await callHandler(makeEvent("POST", "/admin/orders/o2/status", {}, { status: "SHIPPED", buyerAlreadyTold: true }));
      expect(JSON.parse(res.body!).shippingNoticeEmailStatus).toBe("skipped");
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("POST /admin/orders/{id}/status sends a shipping-notice email to the buyer when a BASE order with a known buyer email ships", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({
        id: "o1",
        status: "SHIPPED",
        channel: "base",
        externalOrderId: "base-order-1",
        productId: "product-1",
        buyerEmail: "buyer@example.com",
        buyerName: "山田 太郎",
        trackingNumber: "123",
        shippingCarrierCode: "Japan Post",
      });
      fakeDb = createFakeDb([[{ name: "My Shop" }]]);

      const res = await callHandler(
        makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED", trackingNumber: "123", shippingCarrierCode: "Japan Post" }),
      );

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).shippingNoticeEmailStatus).toBe("sent");
      expect(sendEmailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "buyer@example.com",
          subject: expect.stringContaining("My Shop"),
          bodyText: expect.stringContaining("base-order-1"),
        }),
      );
    });

    it("POST /admin/orders/{id}/status records a sync_error (but still succeeds) when the shipping-notice email itself fails to send", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({
        id: "o1",
        status: "SHIPPED",
        channel: "base",
        externalOrderId: "base-order-1",
        productId: "product-1",
        buyerEmail: "buyer@example.com",
      });
      fakeDb = createFakeDb([[{ name: "My Shop" }]]);
      sendEmailMock.mockRejectedValueOnce(new Error("SES_FROM_EMAIL is not configured"));

      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED" }));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).shippingNoticeEmailStatus).toBe("failed");
      expect(recordSyncErrorMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ tenantId: TENANT_A, channel: "base", errorCode: "shipping_notice_email_failed" }),
      );
    });

    it("POST /admin/orders/{id}/status skips the shipping-notice email when the BASE order has no known buyer email", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({ id: "o1", status: "SHIPPED", channel: "base", externalOrderId: "base-order-1" });

      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED" }));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).shippingNoticeEmailStatus).toBe("skipped");
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("POST /admin/orders/{id}/status skips the eBay push when no tracking number was provided", async () => {
      transitionOrderStatusMock.mockResolvedValueOnce({
        id: "o1",
        status: "SHIPPED",
        channel: "ebay",
        externalOrderId: "ext-order-1",
        ebayLineItemId: "li-1",
      });

      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/status", {}, { status: "SHIPPED" }));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).ebayTrackingSyncStatus).toBe("skipped");
      expect(createShippingFulfillmentMock).not.toHaveBeenCalled();
    });

    it("POST /admin/orders/{id}/finalize-profit snapshots the profit", async () => {
      finalizeOrderProfitMock.mockResolvedValueOnce({ id: "o1", finalizedNetProfitUsdCents: 1000 });
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/finalize-profit"));
      expect(res.statusCode).toBe(200);
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: "order_profit_finalized", entityId: "o1" }),
      );
    });

    it("POST /admin/orders/{id}/finalize-profit refuses an order nobody knows the price of, and records nothing", async () => {
      finalizeOrderProfitMock.mockRejectedValueOnce(new OrderPriceUnknownErrorFake("o1"));
      const res = await callHandler(makeEvent("POST", "/admin/orders/o1/finalize-profit"));
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body!)).toMatchObject({ error: "sale_price_unknown", message: expect.stringContaining("分からない") });
      expect(recordAuditLogMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/purchase-info requires costJpy", async () => {
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/purchase-info", {}, {}));
      expect(res.statusCode).toBe(400);
    });

    it("POST /admin/products/{id}/purchase-info records the cost and audit log", async () => {
      fakeDb = createFakeDb([[{ id: "p1" }]]);
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/purchase-info", {}, { costJpy: 3000 }));
      expect(res.statusCode).toBe(200);
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: "product_purchased", entityId: "p1" }),
      );
    });

    it("GET /admin/products/{id}/inventory-breakdown returns 404 when the product/inventory row is missing", async () => {
      getInventoryBreakdownMock.mockResolvedValueOnce(null);
      const res = await callHandler(makeEvent("GET", "/admin/products/p1/inventory-breakdown"));
      expect(res.statusCode).toBe(404);
    });

    it("GET /admin/products/{id}/inventory-breakdown returns the breakdown", async () => {
      getInventoryBreakdownMock.mockResolvedValueOnce({ productId: "p1", onHand: 5, reserved: 1, available: 5, safetyBuffer: 1, sellableByChannel: {} });
      const res = await callHandler(makeEvent("GET", "/admin/products/p1/inventory-breakdown"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toMatchObject({ onHand: 5, reserved: 1 });
    });

    it("GET /admin/stale-products lists stale products", async () => {
      findStaleProductsMock.mockResolvedValueOnce([{ productId: "p1", daysListed: 45, level: "stale_30" }]);
      const res = await callHandler(makeEvent("GET", "/admin/stale-products"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ staleProducts: [{ productId: "p1", daysListed: 45, level: "stale_30" }] });
    });

    it("POST /admin/products/{id}/stale-suggestion returns 404 when the product doesn't exist", async () => {
      fakeDb = createFakeDb([[]]);
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/stale-suggestion"));
      expect(res.statusCode).toBe(404);
    });

    it("POST /admin/products/{id}/stale-suggestion generates a live AI suggestion without persisting it", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [], createdAt: new Date(Date.now() - 45 * 86400000) }],
      ]);
      suggestStaleProductImprovementMock.mockResolvedValueOnce({ suggestion: "Cut the price.", suggestedActions: ["Cut price by 15%"] });
      lastSaleDatesMock.mockResolvedValueOnce(new Map([["p1", new Date(Date.now() - 32 * 86400000)]]));
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/stale-suggestion"));
      expect(res.statusCode).toBe(200);
      expect(suggestStaleProductImprovementMock.mock.lastCall?.[2]).toBe(32); // since it last sold
      expect(JSON.parse(res.body!)).toMatchObject({ productId: "p1", suggestion: "Cut the price." });
      expect(admitAiProcessingMock).toHaveBeenCalledWith(fakeDb, TENANT_A, expect.objectContaining({ plan: "standard" }), process.env);
      expect(settleAiCallsMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION, [], process.env);
      expect(releaseAiProcessingMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/stale-suggestion answers 503 in protect mode without reserving AI budget", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [], createdAt: new Date() }],
      ]);
      getServiceStateMock.mockResolvedValue({ serviceMode: "protect", signupsOpen: false, reason: "deficit" });
      admitAiProcessingMock.mockClear();

      const res = await callHandler(makeEvent("POST", "/admin/products/p1/stale-suggestion"));

      expect(res.statusCode).toBe(503);
      const body = JSON.parse(res.body!);
      expect(body.error).toBe("ai_paused");
      expect(JSON.stringify(body)).not.toContain("deficit");
      expect(admitAiProcessingMock).not.toHaveBeenCalled();
      expect(suggestStaleProductImprovementMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/stale-suggestion returns 429 once the tenant is at its plan's monthly AI limit", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [], createdAt: new Date() }],
      ]);
      admitAiProcessingMock.mockResolvedValueOnce({ ok: false, reason: "daily_limit" });
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/stale-suggestion"));
      expect(res.statusCode).toBe(429);
      expect(JSON.parse(res.body!)).toEqual({ error: "ai_quota_exceeded", reason: "daily_limit", message: "refused: daily_limit" });
      expect(suggestStaleProductImprovementMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/stale-suggestion releases the reservation when the AI call fails", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [], createdAt: new Date() }],
      ]);
      suggestStaleProductImprovementMock.mockRejectedValueOnce(new Error("model provider timed out"));
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/stale-suggestion"));
      expect(res.statusCode).toBe(500);
      expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION);
    });

    it("POST /admin/products/{id}/stale-suggestion uses the tenant's plan for the AI pool and answers 429 with the reopen time once the free pool is spent", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [], createdAt: new Date() }],
      ]);
      // The request reads the billing status more than once (auth gating, then AI admission).
      getTenantBillingStatusMock.mockResolvedValue({ plan: "free", status: "active", stripeCustomerId: null });
      const retryAt = new Date("2026-12-20T08:00:00.000Z");
      suggestStaleProductImprovementMock.mockRejectedValueOnce(new FakeAiCapacityError("free_pool_spent", retryAt));
      let res;
      try {
        res = await callHandler(makeEvent("POST", "/admin/products/p1/stale-suggestion"));
      } finally {
        getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
      }
      expect(createPlatformAiClientMock).toHaveBeenCalledWith(fakeDb, process.env, expect.objectContaining({ plan: "free" }), "text");
      expect(res.statusCode).toBe(429);
      expect(JSON.parse(res.body!)).toEqual({
        error: "ai_capacity",
        reason: "free_pool_spent",
        retryAt: retryAt.toISOString(),
        message: `wait until ${retryAt.toISOString()}`,
      });
      expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION);
      expect(settleAiCallsMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/sns/script asks to retry in a minute when the free pool is momentarily busy", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [] }],
      ]);
      generateSnsScriptMock.mockRejectedValueOnce(new FakeAiCapacityError("busy", new Date("2026-12-19T03:01:00.000Z")));
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/sns/script"));
      expect(res.statusCode).toBe(429);
      const body = JSON.parse(res.body!);
      expect(body).toMatchObject({ error: "ai_capacity", reason: "busy" });
      expect(body.message).toContain("1分");
      expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION);
      expect(upsertSnsScriptMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/sns/script releases the reservation when no AI key is configured", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [] }],
      ]);
      createPlatformAiClientMock.mockImplementationOnce(() => {
        throw new Error("GEMINI_API_KEY is required for AI");
      });
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/sns/script"));
      expect(res.statusCode).toBe(500);
      expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION);
      expect(generateSnsScriptMock).not.toHaveBeenCalled();
    });

    it("GET /admin/products/{id}/sns returns the sns content row (or null)", async () => {
      getSnsContentMock.mockResolvedValueOnce(null);
      const res = await callHandler(makeEvent("GET", "/admin/products/p1/sns"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ snsContent: null });
    });

    it("POST /admin/products/{id}/sns/script generates and persists a script", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [] }],
      ]);
      generateSnsScriptMock.mockResolvedValueOnce({ scriptText: "Check this out!", needsHumanReview: true, reviewNotes: [] });
      upsertSnsScriptMock.mockResolvedValueOnce({ productId: "p1", scriptText: "Check this out!" });
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/sns/script"));
      expect(res.statusCode).toBe(200);
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: "sns_script_generated", entityId: "p1" }),
      );
      expect(admitAiProcessingMock).toHaveBeenCalledWith(fakeDb, TENANT_A, expect.objectContaining({ plan: "standard" }), process.env);
      expect(settleAiCallsMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION, [], process.env);
      expect(releaseAiProcessingMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/sns/script returns 429 once the tenant is at its plan's monthly AI limit", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [] }],
      ]);
      admitAiProcessingMock.mockResolvedValueOnce({ ok: false, reason: "daily_limit" });
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/sns/script"));
      expect(res.statusCode).toBe(429);
      expect(JSON.parse(res.body!)).toEqual({ error: "ai_quota_exceeded", reason: "daily_limit", message: "refused: daily_limit" });
      expect(generateSnsScriptMock).not.toHaveBeenCalled();
    });

    it("POST /admin/products/{id}/sns/script releases the reservation when generation or persistence fails", async () => {
      fakeDb = createFakeDb([
        [{ id: "p1", title: "T", descriptionJa: "d", brand: null, material: null, sizeLabel: null, priceJpy: 3000, images: [] }],
      ]);
      generateSnsScriptMock.mockRejectedValueOnce(new Error("model provider timed out"));
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/sns/script"));
      expect(res.statusCode).toBe(500);
      expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION);
    });

    it("POST /admin/products/{id}/sns/status marks posting flags", async () => {
      fakeDb = createFakeDb([[{ id: "p1" }]]);
      markSnsStatusMock.mockResolvedValueOnce({ productId: "p1", videoCreated: true });
      const res = await callHandler(makeEvent("POST", "/admin/products/p1/sns/status", {}, { videoCreated: true }));
      expect(res.statusCode).toBe(200);
      expect(markSnsStatusMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, "p1", { videoCreated: true });
    });

    it("POST /admin/products/{id}/sns/status returns 404 and never touches sns_content for a product belonging to another tenant", async () => {
      // IDOR regression: sns_content.productId is its own primary key, not a
      // (tenantId, productId) composite, and markSnsStatus's upsert never checks or sets
      // tenantId on conflict -- without the ownership check this route now does first, a
      // caller could flip another tenant's SNS flags (or silently create a misattributed
      // row) purely by guessing a productId it doesn't own.
      fakeDb = createFakeDb([[]]); // no product_master row for this tenant+id
      const res = await callHandler(makeEvent("POST", "/admin/products/other-tenants-product/sns/status", {}, { videoCreated: true }));
      expect(res.statusCode).toBe(404);
      expect(JSON.parse(res.body!)).toEqual({ error: "product_not_found" });
      expect(markSnsStatusMock).not.toHaveBeenCalled();
    });

    it("GET /admin/sync/state requires a channel", async () => {
      const res = await callHandler(makeEvent("GET", "/admin/sync/state"));
      expect(res.statusCode).toBe(400);
    });

    it("GET /admin/sync/state returns the computed state", async () => {
      computeChannelSyncStateMock.mockResolvedValueOnce({ channel: "ebay", state: "HEALTHY", reasons: [] });
      const res = await callHandler(makeEvent("GET", "/admin/sync/state", { channel: "ebay" }));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ channel: "ebay", state: "HEALTHY", reasons: [] });
    });

    it("GET /admin/oauth/status reports both channels as not connected for a brand-new tenant", async () => {
      fakeDb = createFakeDb([[]]);
      listConnectedAccountIdsMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      const res = await callHandler(makeEvent("GET", "/admin/oauth/status"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        base: false,
        ebay: false,
        ebayPoliciesConfigured: false,
        ebayLocationConfigured: false,
        ebaySandbox: false,
      });
    });

    it("GET /admin/oauth/status reports a channel connected once an account id exists for it", async () => {
      fakeDb = createFakeDb([[]]);
      listConnectedAccountIdsMock.mockResolvedValueOnce(["base-acct-1"]).mockResolvedValueOnce([]);
      const res = await callHandler(makeEvent("GET", "/admin/oauth/status"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        base: true,
        ebay: false,
        ebayPoliciesConfigured: false,
        ebayLocationConfigured: false,
        ebaySandbox: false,
      });
    });

    it("GET /admin/oauth/status reports ebayPoliciesConfigured once the onboarding policies step has run", async () => {
      fakeDb = createFakeDb([[{ ebayFulfillmentPolicyId: "fp-1", ebayLocationKey: null }]]);
      listConnectedAccountIdsMock.mockResolvedValueOnce(["base-acct-1"]).mockResolvedValueOnce(["ebay-acct-1"]);
      const res = await callHandler(makeEvent("GET", "/admin/oauth/status"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        base: true,
        ebay: true,
        ebayPoliciesConfigured: true,
        ebayLocationConfigured: false,
        ebaySandbox: false,
      });
    });

    it("GET /admin/oauth/status says when this service's eBay keys are the Sandbox ones (nothing reaches real buyers)", async () => {
      fakeDb = createFakeDb([[]]);
      listConnectedAccountIdsMock.mockResolvedValueOnce([]).mockResolvedValueOnce(["ebay-acct-1"]);
      getAppCredentialsMock.mockResolvedValueOnce({ clientId: "cid", clientSecret: "s", ruName: "ru", sandbox: true });
      const res = await callHandler(makeEvent("GET", "/admin/oauth/status"));
      expect(JSON.parse(res.body!).ebaySandbox).toBe(true);
    });

    it("GET /admin/oauth/status reports ebayLocationConfigured once the onboarding location step has run", async () => {
      fakeDb = createFakeDb([[{ ebayFulfillmentPolicyId: "fp-1", ebayLocationKey: "osaka-main" }]]);
      listConnectedAccountIdsMock.mockResolvedValueOnce(["base-acct-1"]).mockResolvedValueOnce(["ebay-acct-1"]);
      const res = await callHandler(makeEvent("GET", "/admin/oauth/status"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        base: true,
        ebay: true,
        ebayPoliciesConfigured: true,
        ebayLocationConfigured: true,
        ebaySandbox: false,
      });
    });

    // What is left out is checked in packages/db/src/shop-audit-log.pg.test.ts.
    it("GET /admin/audit-log answers with this shop's records", async () => {
      listShopAuditLogMock.mockResolvedValueOnce([{ id: "a1", action: "ebay_listing_published" }]);
      const res = await callHandler(makeEvent("GET", "/admin/audit-log"));
      expect(JSON.parse(res.body!)).toEqual({ auditLog: [{ id: "a1", action: "ebay_listing_published" }] });
      expect(listShopAuditLogMock).toHaveBeenCalledWith(fakeDb, TENANT_A, {});
    });

    it("GET /admin/audit-log reads only as many as asked for, never more than 200, and only one product's when named", async () => {
      listShopAuditLogMock.mockResolvedValue([]);
      const asked = async (query: Record<string, string>) => {
        await callHandler({ ...makeEvent("GET", "/admin/audit-log"), queryStringParameters: query });
        return listShopAuditLogMock.mock.lastCall![2];
      };
      expect(await asked({ limit: "6" })).toEqual({ limit: 6 });
      expect(await asked({ limit: "10", product: "p1" })).toEqual({ limit: 10, productId: "p1" });
      expect(await asked({ limit: "100000" })).toEqual({ limit: 200 });
      for (const limit of ["", "0", "-1", "1.5", "all"]) expect(await asked({ limit }), limit).toEqual({});
      // An empty name is no product, not the whole shop.
      expect(await asked({ product: "" })).toEqual({ productId: "" });
    });

    // The figures themselves are checked in packages/db/src/shop-health.pg.test.ts.
    it("GET /admin/slo answers with this shop's own figures, for a period of a day unless a sensible one is asked for", async () => {
      const shop = { stock: { found: 1, open: 0 }, english: { made: 2, open: 1 }, stopped: [{ type: "ebay_sync", count: 1 }] };
      getShopHealthMock.mockResolvedValue(shop);
      for (const [asked, hours] of [["", 24], ["168", 168], ["abc", 24], ["-5", 24], ["99999", 24]] as const) {
        getShopHealthMock.mockClear();
        const res = await callHandler(makeEvent("GET", "/admin/slo", asked ? { windowHours: asked } : {}));
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body!)).toMatchObject({ windowHours: hours, ...shop });
        const [, tenant, since] = getShopHealthMock.mock.calls[0]! as [unknown, string, Date];
        expect(tenant).toBe(TENANT_A);
        expect(Math.round((Date.now() - since.getTime()) / 3_600_000)).toBe(hours);
      }
    });

    // The figures themselves are checked in packages/db/src/commerce.pg.test.ts.
    it("GET /admin/commerce-dashboard reads the products in one go and gives today's rate with them", async () => {
      listCommerceProductsMock.mockResolvedValueOnce({ products: [{ productId: "p1" }], total: 140, waitingApproval: 2 });
      const res = await callHandler(makeEvent("GET", "/admin/commerce-dashboard"));
      expect(JSON.parse(res.body!)).toEqual({ products: [{ productId: "p1" }], total: 140, waitingApproval: 2, usdPerJpy: 0.0067 });
      expect(listCommerceProductsMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, 0.0067, 100);
    });

    it("GET /admin/dashboard/summary adds up this month and the last, 14 days, and what is on sale", async () => {
      const now = new Date();
      const placedAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 12));
      fakeDb = createFakeDb([[{ id: "o1", productId: "p1", channel: "ebay", status: "DELIVERED", placedAt, profitFinalizedAt: null, finalizedNetProfitUsdCents: null }]]);
      countChannelListingsByStatusMock.mockResolvedValueOnce(5).mockResolvedValueOnce(3); // eBay, then BASE
      getLiveOrderProfitMock.mockReturnValueOnce({ revenueUsdCents: 10000, costUsdCents: 6000, netProfitUsdCents: 4000, profitMarginBasisPoints: 4000 });

      const res = await callHandler(makeEvent("GET", "/admin/dashboard/summary"));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed.currentMonth).toMatchObject({ revenueUsdCents: 10000, netProfitUsdCents: 4000, orderCount: 1, ordersByChannel: { ebay: 1 } });
      expect(parsed.previousMonth).toMatchObject({ revenueUsdCents: 0, netProfitUsdCents: 0, orderCount: 0 });
      expect(parsed.trend).toHaveLength(14);
      expect([parsed.ebayPublishedCount, parsed.basePublishedCount]).toEqual([5, 3]);
    });

    it("GET /admin/dashboard/summary returns zeros with no orders yet", async () => {
      fakeDb = createFakeDb([[]]);

      const res = await callHandler(makeEvent("GET", "/admin/dashboard/summary"));
      expect(res.statusCode).toBe(200);
      const parsed = JSON.parse(res.body!);
      expect(parsed.currentMonth).toMatchObject({ revenueUsdCents: 0, orderCount: 0, profitMarginBasisPoints: null });
      expect(parsed.ebayPublishedCount).toBe(0);
      expect(getLiveOrderProfitMock).not.toHaveBeenCalled();
    });
  });

  describe("tenant isolation", () => {
    it("returns 403 rather than defaulting to any tenant when the custom:tenant_id claim is missing", async () => {
      fakeDb = createFakeDb([]);
      const res = await callHandler(makeEvent("GET", "/admin/products", {}, undefined, { email: "admin@example.com" }));
      expect(res.statusCode).toBe(403);
    });

    it("GET /admin/products filters by the caller's own tenantId, not just status/limit", async () => {
      fakeDb = createFakeDb([[]]);
      await callHandler(makeEvent("GET", "/admin/products"));
      // `where` is opaque in this fakeDb, but the route only ever builds it from
      // eq(productMaster.tenantId, tenantId) -- exercised for real by packages/db's own
      // tenant-scoping tests; this proves the route at least reaches that call with a tenant
      // in scope, i.e. it didn't short-circuit before tenantIdFromEvent ran.
      expect(getDbMock).toHaveBeenCalled();
    });
  });

  describe("GET /admin/oauth/{channel}/authorize-url", () => {
    const CONFIG_ENV = ["BASE_APP_CREDENTIALS", "EBAY_APP_CREDENTIALS", "SHOPIFY_APP_CREDENTIALS", "BASE_OAUTH_REDIRECT_URI", "SHOPIFY_OAUTH_REDIRECT_URI"];
    beforeEach(() => {
      for (const name of CONFIG_ENV) process.env[name] = "set";
    });
    afterEach(() => {
      for (const name of CONFIG_ENV) delete process.env[name];
    });

    it("returns 503 channel_not_configured (not a bare 500) when the operator has not set up that channel's app yet", async () => {
      fakeDb = createFakeDb([]);
      delete process.env.BASE_APP_CREDENTIALS;
      getAppCredentialsMock.mockClear();
      const res = await callHandler(makeEvent("GET", "/admin/oauth/base/authorize-url"));
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body!)).toEqual({ error: "channel_not_configured", channel: "base" });
      expect(getAppCredentialsMock).not.toHaveBeenCalled();
    });

    it("mints a signed state from the caller's own tenantId and returns eBay's consent URL", async () => {
      fakeDb = createFakeDb([]);
      getAppCredentialsMock.mockResolvedValueOnce({ clientId: "cid", clientSecret: "csecret", ruName: "ru-1" });
      const res = await callHandler(makeEvent("GET", "/admin/oauth/ebay/authorize-url"));
      expect(res.statusCode).toBe(200);
      expect(signStateMock).toHaveBeenCalledWith("csecret", TENANT_A);
      expect(getAuthorizationUrlMock).toHaveBeenCalledWith("signed-state", "ru-1");
      expect(JSON.parse(res.body!)).toEqual({ url: "https://ebay.example/oauth?state=signed-state" });
    });

    it("does the same for BASE -- this authenticated route is now the sole entry point for both channels", async () => {
      fakeDb = createFakeDb([]);
      signStateMock.mockClear();
      getAppCredentialsMock.mockResolvedValueOnce({ clientId: "base-cid", clientSecret: "base-csecret" });

      const res = await callHandler(makeEvent("GET", "/admin/oauth/base/authorize-url"));

      expect(res.statusCode).toBe(200);
      expect(signStateMock).toHaveBeenCalledWith("base-csecret", TENANT_A);
      const { url } = JSON.parse(res.body!) as { url: string };
      const parsed = new URL(url);
      expect(parsed.searchParams.get("client_id")).toBe("base-cid");
      expect(parsed.searchParams.get("state")).toBe("signed-state");
      expect(parsed.searchParams.get("redirect_uri")).toBe("https://api.example/oauth/base/callback");
    });

    it("never accepts a client-supplied tenantId -- the state is always minted from the caller's own authenticated tenantId", async () => {
      fakeDb = createFakeDb([]);
      signStateMock.mockClear();
      getAppCredentialsMock.mockResolvedValueOnce({ clientId: "cid", clientSecret: "csecret", ruName: "ru-1" });

      await callHandler(makeEvent("GET", "/admin/oauth/ebay/authorize-url", { tenantId: "some-other-tenant" }));

      // The query string is simply never read for this -- tenantId always comes from
      // the caller's own Supabase-verified identity (TENANT_A in these tests).
      expect(signStateMock).toHaveBeenCalledWith("csecret", TENANT_A);
    });

    it("returns 400 for a channel that isn't implemented yet, rather than falling through to a generic 404", async () => {
      fakeDb = createFakeDb([]);
      const res = await callHandler(makeEvent("GET", "/admin/oauth/amazon/authorize-url"));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!)).toEqual({ error: "unknown_channel" });
    });

    it("requires a ?shop= query param for Shopify -- unlike BASE/eBay, its authorize URL is store-specific", async () => {
      fakeDb = createFakeDb([]);
      const res = await callHandler(makeEvent("GET", "/admin/oauth/shopify/authorize-url"));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!)).toEqual({ error: "missing_shop" });
      expect(getAppCredentialsMock).not.toHaveBeenCalledWith("shopify");
    });

    it("rejects a shop value that isn't a real Shopify subdomain before ever building a URL from it", async () => {
      fakeDb = createFakeDb([]);
      const res = await callHandler(makeEvent("GET", "/admin/oauth/shopify/authorize-url", { shop: "evil.com/path" }));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!)).toEqual({ error: "invalid_shop" });
    });

    it("mints a signed state and builds the store-specific Shopify consent URL from a valid ?shop=", async () => {
      fakeDb = createFakeDb([]);
      signStateMock.mockClear();
      getAppCredentialsMock.mockResolvedValueOnce({ clientId: "shopify-cid", clientSecret: "shopify-csecret" });

      const res = await callHandler(makeEvent("GET", "/admin/oauth/shopify/authorize-url", { shop: "my-store.myshopify.com" }));

      expect(res.statusCode).toBe(200);
      expect(normalizeShopDomainMock).toHaveBeenCalledWith("my-store.myshopify.com");
      expect(createShopifyAdapterMock).toHaveBeenCalledWith({ clientId: "shopify-cid", clientSecret: "shopify-csecret" }, "my-store");
      expect(signStateMock).toHaveBeenCalledWith("shopify-csecret", TENANT_A);
      expect(JSON.parse(res.body!)).toEqual({ url: "https://my-store.myshopify.com/oauth?state=signed-state" });
    });
  });

  describe("billing", () => {
    beforeEach(() => {
      getTenantBillingStatusMock.mockClear();
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
      billingPortalSessionsCreateMock.mockClear();
      checkoutSessionsCreateMock.mockClear();
      subscriptionsUpdateMock.mockClear();
      subscriptionsRetrieveMock.mockClear();
      resolvePlanPriceIdsMock.mockClear();
      resolvePlanPriceIdsMock.mockReturnValue({ standard: "price_standard" });
      recordAuditLogMock.mockClear();
    });

    it("blocks every other route with 402 when the tenant isn't active", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "pending_payment", stripeCustomerId: null });
      fakeDb = createFakeDb([]);

      const res = await callHandler(makeEvent("GET", "/admin/products"));

      expect(res.statusCode).toBe(402);
      expect(JSON.parse(res.body!)).toEqual({ error: "billing_inactive", status: "pending_payment", gracePeriodEndsAt: null, trialEndsAt: null });
    });

    it("GET /admin/billing/status is reachable even when the tenant is inactive, and reports Stripe test-mode", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "past_due", stripeCustomerId: "cus_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123" });

      const res = await callHandler(makeEvent("GET", "/admin/billing/status"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ plan: "standard", status: "past_due", testMode: true, gracePeriodEndsAt: null, trialEndsAt: null });
    });

    it("GET /admin/billing/status reports testMode false for a live Stripe secret key", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: "cus_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_live_abc123" });

      const res = await callHandler(makeEvent("GET", "/admin/billing/status"));

      expect(JSON.parse(res.body!)).toEqual({ plan: "standard", status: "active", testMode: false, gracePeriodEndsAt: null, trialEndsAt: null });
    });

    it("GET /admin/billing/status still succeeds with testMode:true when the Stripe secret isn't configured (not JSON)", async () => {
      // This route is billing-exempt and checked on every page load -- a not-yet-populated
      // Stripe secret (still holding CDK's generated placeholder, not real credentials) must
      // never break it, only the testMode hint.
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
      getAppCredentialsMock.mockRejectedValueOnce(new SyntaxError("Unexpected token in JSON"));

      const res = await callHandler(makeEvent("GET", "/admin/billing/status"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ plan: "standard", status: "active", testMode: true, gracePeriodEndsAt: null, trialEndsAt: null });
    });

    it("GET /admin/billing/status reports gracePeriodEndsAt for a canceled_grace tenant", async () => {
      const endsAt = new Date("2026-03-01T00:00:00Z");
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "canceled_grace",
        stripeCustomerId: "cus_1",
        gracePeriodEndsAt: endsAt,
      });

      const res = await callHandler(makeEvent("GET", "/admin/billing/status"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        plan: "standard",
        status: "canceled_grace",
        testMode: true,
        gracePeriodEndsAt: endsAt.toISOString(),
        trialEndsAt: null,
      });
    });

    it("allows GET routes for a canceled_grace tenant still within its grace period", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "canceled_grace",
        stripeCustomerId: "cus_1",
        gracePeriodEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      fakeDb = createFakeDb([]);

      const res = await callHandler(makeEvent("GET", "/admin/products"));

      expect(res.statusCode).not.toBe(402);
    });

    it("blocks writes with 402 for a canceled_grace tenant still within its grace period", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "canceled_grace",
        stripeCustomerId: "cus_1",
        gracePeriodEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });

      const res = await callHandler(makeEvent("POST", "/admin/products/p1/approve-ebay-listing"));

      expect(res.statusCode).toBe(402);
      expect(JSON.parse(res.body!)).toMatchObject({ error: "billing_inactive", status: "canceled_grace" });
    });

    it("blocks GET routes with 402 once a canceled_grace tenant's grace period has ended", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "canceled_grace",
        stripeCustomerId: "cus_1",
        gracePeriodEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      });

      const res = await callHandler(makeEvent("GET", "/admin/products"));

      expect(res.statusCode).toBe(402);
      expect(JSON.parse(res.body!)).toMatchObject({ error: "billing_inactive", status: "canceled_grace" });
    });

    it("GET /admin/billing/details returns the real Stripe payment method, invoices, and subscription period", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "active",
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
      });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123" });
      customersRetrieveMock.mockResolvedValueOnce({
        deleted: false,
        email: "demo@example.com",
        invoice_settings: {
          default_payment_method: { card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2028 } },
        },
      });
      invoicesListMock.mockResolvedValueOnce({
        data: [
          {
            id: "in_1",
            number: "INV-202404",
            amount_paid: 980000,
            created: 1735689600,
            status: "paid",
            hosted_invoice_url: "https://invoice.stripe.example/in_1",
          },
        ],
      });
      subscriptionsRetrieveMock.mockResolvedValueOnce({
        status: "active",
        cancel_at_period_end: false,
        items: {
          data: [
            {
              current_period_end: 1738368000,
              price: { unit_amount: 980000, currency: "usd", recurring: { interval: "month" } },
            },
          ],
        },
      });

      const res = await callHandler(makeEvent("GET", "/admin/billing/details"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        paymentMethod: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2028 },
        invoices: [
          {
            id: "in_1",
            number: "INV-202404",
            amountUsdCents: 980000,
            amountMinorUnits: 980000,
            createdAt: new Date(1735689600 * 1000).toISOString(),
            status: "paid",
            hostedInvoiceUrl: "https://invoice.stripe.example/in_1",
          },
        ],
        subscription: {
          currentPeriodEnd: new Date(1738368000 * 1000).toISOString(),
          cancelAtPeriodEnd: false,
          priceAmount: 980000,
          priceCurrency: "usd",
          priceInterval: "month",
          trialEnd: null,
        },
        billingEmail: "demo@example.com",
      });
    });

    it("GET /admin/billing/details reports trialEnd while the free trial is running", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "active",
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
      });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123" });
      customersRetrieveMock.mockResolvedValueOnce({ deleted: false, invoice_settings: {} });
      invoicesListMock.mockResolvedValueOnce({ data: [] });
      subscriptionsRetrieveMock.mockResolvedValueOnce({
        status: "trialing",
        trial_end: 1738368000,
        cancel_at_period_end: false,
        items: {
          data: [
            {
              current_period_end: 1740960000,
              price: { unit_amount: 980000, currency: "usd", recurring: { interval: "month" } },
            },
          ],
        },
      });

      const res = await callHandler(makeEvent("GET", "/admin/billing/details"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).subscription).toMatchObject({ trialEnd: new Date(1738368000 * 1000).toISOString() });
    });

    it("GET /admin/billing/details returns 400 when the (active) tenant somehow has no Stripe customer id", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });

      const res = await callHandler(makeEvent("GET", "/admin/billing/details"));

      expect(res.statusCode).toBe(400);
    });

    it("POST /admin/billing/cancel schedules cancellation at period end and records an audit log entry", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "active",
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
      });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123" });
      subscriptionsUpdateMock.mockResolvedValueOnce({
        cancel_at_period_end: true,
        items: { data: [{ current_period_end: 1738368000 }] },
      });

      const res = await callHandler(makeEvent("POST", "/admin/billing/cancel"));

      expect(res.statusCode).toBe(200);
      expect(subscriptionsUpdateMock).toHaveBeenCalledWith("sub_1", { cancel_at_period_end: true });
      expect(JSON.parse(res.body!)).toEqual({
        cancelAtPeriodEnd: true,
        currentPeriodEnd: new Date(1738368000 * 1000).toISOString(),
      });
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: "subscription_cancel_scheduled", entityType: "tenant" }),
      );
    });

    it("GET /admin/tenant returns the tenant's real registered name and settings fields", async () => {
      fakeDb = createFakeDb([
        [{ id: TENANT_A, name: "Acme Inc", address: null, timezone: "Asia/Tokyo", language: "ja", contactEmail: null }],
      ]);

      const res = await callHandler(makeEvent("GET", "/admin/tenant"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ id: TENANT_A, name: "Acme Inc", address: null, timezone: "Asia/Tokyo", language: "ja", contactEmail: null });
    });

    it("PATCH /admin/tenant updates the tenant info card fields and records an audit log entry", async () => {
      fakeDb = createFakeDb([
        [{ id: TENANT_A, name: "New Name", address: "東京都渋谷区神宮前1-2-3", timezone: "Asia/Tokyo", language: "ja", contactEmail: "demo@example.com" }],
      ]);

      const res = await callHandler(
        makeEvent("PATCH", "/admin/tenant", {}, { name: "New Name", address: "東京都渋谷区神宮前1-2-3", contactEmail: "demo@example.com" }),
      );

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        id: TENANT_A,
        name: "New Name",
        address: "東京都渋谷区神宮前1-2-3",
        timezone: "Asia/Tokyo",
        language: "ja",
        contactEmail: "demo@example.com",
      });
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "tenant_settings_updated", entityType: "tenant" }));
    });

    it("PATCH /admin/tenant refuses an address no notice can reach, and a shop without a name", async () => {
      fakeDb = createFakeDb([]);
      for (const [body, error] of [
        [{ name: "New Name", contactEmail: "abc" }, "invalid_contact_email"],
        [{ contactEmail: "a@example.com, b@example.com" }, "invalid_contact_email"],
        [{ name: " \u3000", contactEmail: "a@example.com" }, "invalid_name"],
        [{ name: null }, "invalid_name"],
        [{ name: "あ".repeat(121) }, "invalid_name"],
        [{ contactEmail: ["a@example.com"] }, "invalid_text"],
        [{ address: 12 }, "invalid_text"],
      ] as const) {
        const res = await callHandler(makeEvent("PATCH", "/admin/tenant", {}, body));
        expect([res.statusCode, JSON.parse(res.body!).error], JSON.stringify(body)).toEqual([400, error]);
      }
    });

    it("PATCH /admin/tenant stores the address as it is sent to, and lets it be cleared", async () => {
      for (const [typed, stored] of [["seller＠example．com", "seller@example.com"], ["", null], [null, null]] as const) {
        fakeDb = createFakeDb([[{ id: TENANT_A, name: "Acme", contactEmail: stored }]]);
        recordAuditLogMock.mockClear();
        expect((await callHandler(makeEvent("PATCH", "/admin/tenant", {}, { contactEmail: typed }))).statusCode).toBe(200);
        expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ after: { contactEmail: stored } }));
      }
    });

    it("GET /admin/tenant/notification-preferences defaults every toggle to true when nothing has been saved yet", async () => {
      fakeDb = createFakeDb([[{ notificationPreferences: null, contactEmail: "shop@example.com" }]]);
      const res = await callHandler(makeEvent("GET", "/admin/tenant/notification-preferences"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        inventoryDiffAlert: true,
        aiDraftCompleted: true,
        billingNotice: true,
        oauthExpiryNotice: true,
        importantNotice: true,
        // Whether a notice can reach the seller at all.
        emailReady: false,
        emailTo: "shop@example.com",
      });
    });

    it("PATCH /admin/tenant/notification-preferences merges a partial update onto the existing saved preferences", async () => {
      fakeDb = createFakeDb([[{ notificationPreferences: { inventoryDiffAlert: false } }]]);
      const res = await callHandler(makeEvent("PATCH", "/admin/tenant/notification-preferences", {}, { aiDraftCompleted: false }));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        inventoryDiffAlert: false,
        aiDraftCompleted: false,
        billingNotice: true,
        oauthExpiryNotice: true,
        importantNotice: true,
      });
    });

    it("GET /admin/tenant/auto-publish returns the policy, today's count and recent holds", async () => {
      getAutoPublishPolicyMock.mockResolvedValueOnce(AP_OFF);
      getAutoPublishedTodayMock.mockResolvedValueOnce(4);
      fakeDb = createFakeDb([[{ productId: "p1", after: { reasons: ["branded_item"] }, createdAt: "2026-12-08T00:00:00Z" }]]);
      const res = await callHandler(makeEvent("GET", "/admin/tenant/auto-publish"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({
        policy: AP_OFF,
        publishedToday: 4,
        recentHolds: [{ productId: "p1", after: { reasons: ["branded_item"] }, createdAt: "2026-12-08T00:00:00Z" }],
      });
    });

    it("PATCH /admin/tenant/auto-publish refuses to turn on without the listing-fee acknowledgement", async () => {
      getAutoPublishPolicyMock.mockResolvedValueOnce(AP_OFF);
      setAutoPublishPolicyMock.mockClear();
      const res = await callHandler(makeEvent("PATCH", "/admin/tenant/auto-publish", {}, { enabled: true }));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!).error).toBe("invalid_auto_publish_policy");
      expect(setAutoPublishPolicyMock).not.toHaveBeenCalled();
    });

    it("PATCH /admin/tenant/auto-publish saves a valid policy and audit-logs before/after", async () => {
      getAutoPublishPolicyMock.mockResolvedValueOnce(AP_OFF);
      setAutoPublishPolicyMock.mockClear();
      const res = await callHandler(makeEvent("PATCH", "/admin/tenant/auto-publish", {}, { enabled: true, acknowledgedListingFees: true, maxPerDay: 20 }));
      expect(res.statusCode).toBe(200);
      const saved = { ...AP_OFF, enabled: true, acknowledgedListingFees: true, maxPerDay: 20 };
      expect(setAutoPublishPolicyMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, saved);
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: "auto_publish_policy_updated", before: AP_OFF, after: saved }),
      );
    });

    it("PATCH /admin/tenant/auto-publish turns on aspect estimates alone, keeping everything else", async () => {
      getAutoPublishPolicyMock.mockResolvedValueOnce(AP_OFF);
      setAutoPublishPolicyMock.mockClear();
      const res = await callHandler(makeEvent("PATCH", "/admin/tenant/auto-publish", {}, { estimateRequiredAspects: true }));
      expect(res.statusCode).toBe(200);
      expect(setAutoPublishPolicyMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, { ...AP_OFF, estimateRequiredAspects: true });
      const bad = await callHandler(makeEvent("PATCH", "/admin/tenant/auto-publish", {}, { estimateRequiredAspects: "yes" }));
      expect(bad.statusCode).toBe(400);
    });

    it("GET /admin/tenant/pricing-defaults returns the tenant's stored defaults", async () => {
      fakeDb = createFakeDb([[{ defaultShippingCostJpyDomestic: 800, defaultShippingCostJpyIntl: 2000, defaultTargetMarginBasisPoints: 2000 }]]);
      const res = await callHandler(makeEvent("GET", "/admin/tenant/pricing-defaults"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ defaultShippingCostJpyDomestic: 800, defaultShippingCostJpyIntl: 2000, defaultTargetMarginBasisPoints: 2000 });
    });

    it("PATCH /admin/tenant/pricing-defaults converts a percent input into stored basis points", async () => {
      fakeDb = createFakeDb([[{ defaultShippingCostJpyDomestic: 800, defaultShippingCostJpyIntl: 2000, defaultTargetMarginBasisPoints: 2000 }]]);
      const res = await callHandler(
        makeEvent("PATCH", "/admin/tenant/pricing-defaults", {}, { defaultShippingCostJpyDomestic: 800, defaultShippingCostJpyIntl: 2000, defaultTargetMarginPercent: 20 }),
      );
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ defaultShippingCostJpyDomestic: 800, defaultShippingCostJpyIntl: 2000, defaultTargetMarginBasisPoints: 2000 });
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "pricing_defaults_updated", entityType: "tenant" }));
    });

    it("POST /admin/oauth/{channel}/disconnect deletes the connection row AND its Secrets Manager token, and records an audit log entry", async () => {
      fakeDb = createFakeDb([]);
      deleteOAuthConnectionsForTenantMock.mockClear();
      const res = await callHandler(makeEvent("POST", "/admin/oauth/ebay/disconnect"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ channel: "ebay", disconnected: true });
      // Must go through deleteOAuthConnectionsForTenant (which deletes the underlying
      // Secrets Manager secret too), never a bare db.delete() that would silently orphan a
      // still-live OAuth token the tenant believes it has revoked.
      expect(deleteOAuthConnectionsForTenantMock).toHaveBeenCalledWith(fakeDb, TENANT_A, "ebay");
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ actor: "admin@example.com", action: "oauth_disconnected", entityType: "oauth_connection", entityId: "ebay" }),
      );
    });

    it("POST /admin/oauth/{channel}/disconnect returns 400 for a channel that isn't implemented yet", async () => {
      fakeDb = createFakeDb([]);
      deleteOAuthConnectionsForTenantMock.mockClear();
      const res = await callHandler(makeEvent("POST", "/admin/oauth/amazon/disconnect"));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!)).toEqual({ error: "unknown_channel" });
      expect(deleteOAuthConnectionsForTenantMock).not.toHaveBeenCalled();
    });

    it("POST /admin/billing/portal-session is reachable even when the tenant is inactive, and returns the Stripe portal URL", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "past_due", stripeCustomerId: "cus_1" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/portal-session"));

      expect(res.statusCode).toBe(200);
      expect(billingPortalSessionsCreateMock).toHaveBeenCalledWith({
        customer: "cus_1",
        return_url: "https://api.example/oauth/base/callback/billing",
      });
      expect(JSON.parse(res.body!)).toEqual({ url: "https://billing.stripe.example/session" });
    });

    it("POST /admin/billing/portal-session returns 400 when the tenant has no Stripe customer yet", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });

      const res = await callHandler(makeEvent("POST", "/admin/billing/portal-session"));

      expect(res.statusCode).toBe(400);
      expect(billingPortalSessionsCreateMock).not.toHaveBeenCalled();
    });

    it("lets a trialing tenant use every route until its trial ends", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "trialing",
        stripeCustomerId: null,
        trialEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });

      const res = await callHandler(makeEvent("POST", "/admin/billing/change-plan", {}, { plan: "pro" }));

      expect(res.statusCode).not.toBe(402);
    });

    it("blocks everything but billing with 402 trial_expired once the trial has ended", async () => {
      const trialEndsAt = new Date(Date.now() - 1000);
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "trialing", stripeCustomerId: null, trialEndsAt });

      const blocked = await callHandler(makeEvent("GET", "/admin/products"));
      expect(blocked.statusCode).toBe(402);
      expect(JSON.parse(blocked.body!)).toEqual({
        error: "billing_inactive",
        status: "trial_expired",
        gracePeriodEndsAt: null,
        trialEndsAt: trialEndsAt.toISOString(),
      });

      const status = await callHandler(makeEvent("GET", "/admin/billing/status"));
      expect(status.statusCode).toBe(200);
      expect(JSON.parse(status.body!)).toEqual(expect.objectContaining({ status: "trial_expired", trialEndsAt: trialEndsAt.toISOString() }));
    });

    it("POST /admin/billing/checkout-session during a trial defers the first charge to the trial's own end date", async () => {
      const trialEndsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "trialing", stripeCustomerId: "cus_1", trialEndsAt });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session"));

      expect(res.statusCode).toBe(200);
      expect(checkoutSessionsCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ subscription_data: { trial_end: Math.floor(trialEndsAt.getTime() / 1000) } }),
      );
    });

    it("POST /admin/billing/checkout-session after the trial has ended charges immediately (no trial)", async () => {
      getTenantBillingStatusMock.mockResolvedValue({
        plan: "standard",
        status: "trialing",
        stripeCustomerId: "cus_1",
        trialEndsAt: new Date(Date.now() - 1000),
      });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session"));

      expect(res.statusCode).toBe(200);
      expect(checkoutSessionsCreateMock).toHaveBeenCalledWith(expect.objectContaining({ subscription_data: undefined }));
    });

    it("POST /admin/billing/checkout-session lets a shop that cancelled come back, charged at once", async () => {
      for (const status of ["canceled_grace", "canceled"]) {
        checkoutSessionsCreateMock.mockClear();
        subscriptionsListMock.mockResolvedValueOnce({ data: [{ status: "canceled" }, { status: "incomplete_expired" }] });
        getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status, stripeCustomerId: "cus_1", trialEndsAt: null });
        getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });
        const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session"));
        expect(res.statusCode).toBe(200);
        expect(checkoutSessionsCreateMock).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_1", subscription_data: undefined }));
      }
    });

    it("POST /admin/billing/checkout-session still refuses a shop whose payment failed: it has a subscription to repair", async () => {
      for (const status of ["active", "past_due"]) {
        getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status, stripeCustomerId: "cus_1" });
        expect((await callHandler(makeEvent("POST", "/admin/billing/checkout-session"))).statusCode).toBe(409);
      }
      expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    });

    it("POST /admin/billing/checkout-session closes older payment pages before it looks for a subscription", async () => {
      const order: string[] = [];
      checkoutSessionsListMock.mockResolvedValueOnce({ data: [{ id: "cs_1" }, { id: "cs_2" }] });
      checkoutSessionsExpireMock.mockImplementationOnce(async () => void order.push("closed cs_1")).mockRejectedValueOnce(new Error("already complete"));
      subscriptionsListMock.mockImplementationOnce(async () => (order.push("looked"), { data: [{ status: "trialing" }] }));
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "trialing", stripeCustomerId: "cus_1", trialEndsAt: new Date(Date.now() + 864e5) });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session"));

      expect(order).toEqual(["closed cs_1", "looked"]);
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body!)).toEqual({ error: "already_subscribed" });
      expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    });

    it("POST /admin/billing/checkout-session defaults to the standard plan's price when no plan is specified", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "pending_payment", stripeCustomerId: "cus_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session"));

      expect(res.statusCode).toBe(200);
      expect(checkoutSessionsCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ line_items: [{ price: "price_standard", quantity: 1 }] }),
      );
      expect(JSON.parse(res.body!)).toEqual({ url: "https://checkout.stripe.example/session" });
    });

    it("POST /admin/billing/checkout-session falls back to the tenant's own stored plan, not hardcoded standard, when none is specified", async () => {
      // Simulates a tenant resuming payment after their original signup-time Stripe Checkout
      // Session creation failed (see signup's confirmSignup) -- the frontend's resume action
      // sends no plan body at all, so this must recover the originally selected "pro" tier
      // from tenants.plan (persisted at signup) rather than silently defaulting to standard.
      getTenantBillingStatusMock.mockResolvedValue({ plan: "pro", status: "pending_payment", stripeCustomerId: "cus_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });
      resolvePlanPriceIdsMock.mockReturnValueOnce({ standard: "price_standard", pro: "price_pro" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session"));

      expect(res.statusCode).toBe(200);
      expect(checkoutSessionsCreateMock).toHaveBeenCalledWith(expect.objectContaining({ line_items: [{ price: "price_pro", quantity: 1 }] }));
    });

    it("POST /admin/billing/checkout-session uses the requested plan's own price when one is specified", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "pending_payment", stripeCustomerId: "cus_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });
      resolvePlanPriceIdsMock.mockReturnValueOnce({ standard: "price_standard", pro: "price_pro" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session", {}, { plan: "pro" }));

      expect(res.statusCode).toBe(200);
      expect(checkoutSessionsCreateMock).toHaveBeenCalledWith(expect.objectContaining({ line_items: [{ price: "price_pro", quantity: 1 }] }));
    });

    it("POST /admin/billing/checkout-session rejects a plan name that isn't a real plan", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "pending_payment", stripeCustomerId: "cus_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session", {}, { plan: "enterprise-deluxe" }));

      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!)).toEqual({ error: "unknown_plan", plan: "enterprise-deluxe" });
      expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    });

    it("POST /admin/billing/checkout-session returns 409 when the requested plan has no configured Stripe price yet", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "pending_payment", stripeCustomerId: "cus_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });
      resolvePlanPriceIdsMock.mockReturnValueOnce({ standard: "price_standard" }); // no "pro" entry

      const res = await callHandler(makeEvent("POST", "/admin/billing/checkout-session", {}, { plan: "pro" }));

      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body!)).toEqual({ error: "plan_not_available", plan: "pro" });
      expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    });

    it("POST /admin/billing/change-plan updates the live subscription's price and audit-logs the request", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeSubscriptionId: "sub_1" });
      getAppCredentialsMock.mockResolvedValueOnce({ secretKey: "sk_test_abc123", priceId: "price_standard" });
      resolvePlanPriceIdsMock.mockReturnValueOnce({ standard: "price_standard", pro: "price_pro" });
      subscriptionsRetrieveMock.mockResolvedValueOnce({ items: { data: [{ id: "si_1" }] } });

      const res = await callHandler(makeEvent("POST", "/admin/billing/change-plan", {}, { plan: "pro" }));

      expect(res.statusCode).toBe(202);
      expect(subscriptionsUpdateMock).toHaveBeenCalledWith("sub_1", {
        items: [{ id: "si_1", price: "price_pro" }],
        proration_behavior: "create_prorations",
      });
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ action: "plan_change_requested", before: { plan: "standard" }, after: { plan: "pro" } }),
      );
    });

    it("billing routes act on the caller's own contract, whatever contract the request names", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: "cus_own", stripeSubscriptionId: "sub_own" });
      resolvePlanPriceIdsMock.mockReturnValueOnce({ standard: "price_standard", pro: "price_pro" });
      subscriptionsRetrieveMock.mockResolvedValueOnce({ items: { data: [{ id: "si_own" }] } });
      const other = { plan: "pro", tenantId: "tenant_other", customer: "cus_other", stripeCustomerId: "cus_other", subscription: "sub_other", stripeSubscriptionId: "sub_other", return_url: "https://evil.example" };

      await callHandler(makeEvent("POST", "/admin/billing/change-plan", {}, other));
      await callHandler(makeEvent("POST", "/admin/billing/portal-session", {}, other));

      expect(subscriptionsUpdateMock).toHaveBeenCalledWith("sub_own", expect.anything());
      expect(billingPortalSessionsCreateMock).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_own" }));
      for (const mock of [subscriptionsRetrieveMock, subscriptionsUpdateMock, billingPortalSessionsCreateMock]) {
        expect(JSON.stringify(mock.mock.calls)).not.toMatch(/_other|evil/);
      }
    });

    it("POST /admin/billing/change-plan returns 409 when already on the requested plan", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "pro", status: "active", stripeSubscriptionId: "sub_1" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/change-plan", {}, { plan: "pro" }));

      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body!)).toEqual({ error: "already_on_plan", plan: "pro" });
      expect(subscriptionsUpdateMock).not.toHaveBeenCalled();
    });

    it("POST /admin/billing/change-plan is blocked by the global billing gate (402) when the tenant isn't active", async () => {
      // /admin/billing/change-plan is deliberately not in billingExemptRoutes -- the global
      // gate at the top of the handler already 402s any non-active tenant before this
      // route's own code ever runs, for any write method (not just GET's grace-period
      // carve-out), so there's no separate "not active" check to test inside the route.
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "past_due", stripeSubscriptionId: "sub_1" });

      const res = await callHandler(makeEvent("POST", "/admin/billing/change-plan", {}, { plan: "pro" }));

      expect(res.statusCode).toBe(402);
      expect(JSON.parse(res.body!)).toEqual({ error: "billing_inactive", status: "past_due", gracePeriodEndsAt: null, trialEndsAt: null });
      expect(subscriptionsUpdateMock).not.toHaveBeenCalled();
    });

    it("allows normal routes through once the tenant is active again", async () => {
      fakeDb = createFakeDb([[]]);

      const res = await callHandler(makeEvent("GET", "/admin/products"));

      expect(res.statusCode).toBe(200);
    });

    it("GET /admin/usage returns product, AI-generation, and eBay-sync usage against the plan's limits", async () => {
      countManagedProductsMock.mockResolvedValueOnce(12);
      getAiUsageMock.mockResolvedValueOnce({ monthCount: 3, dayCount: 2, monthCostMilliJpy: 1500 });
      getMonthlyEbaySyncCountMock.mockResolvedValueOnce(7);
      getMonthlyPhotoUploadCountMock.mockResolvedValueOnce(41);

      const res = await callHandler(makeEvent("GET", "/admin/usage"));

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body!);
      // Standard: 1,500 managed products (Pricing Registry), counted by countManagedProducts.
      expect(body.products).toEqual({ used: 12, limit: 1500 });
      expect(body.aiGenerations).toMatchObject({ used: 3, limit: 2000 });
      expect(typeof body.aiGenerations.periodStart).toBe("string");
      expect(body.aiGenerationsToday).toMatchObject({ used: 2, limit: 100 });
      expect(body.aiCost).toMatchObject({ usedJpy: 2, budgetJpy: 500 });
      expect(body.ebaySyncs).toMatchObject({ used: 7, limit: 6000 });
      expect(typeof body.ebaySyncs.periodStart).toBe("string");
      expect(body.photoUploads).toMatchObject({ used: 41, limit: 2000 });
      // Auto-publish: counted today, stopped at the plan's limit.
      expect(body.autoPublishToday).toMatchObject({ used: 0, limit: 1500 });
      // eBay's free listings (250 a month), shown because the standard plan can go past them.
      expect(body.ebayListings).toEqual({ active: 0, freePerMonth: 250, insertionFeeUsdCents: 35, planCanExceed: true });
    });

    describe("product edit (V2 一元管理)", () => {
      it.each([
        ["edit", { titleEn: "x" }], ["stock", { seen: 2, stock: 1 }], ["cross-list", { channel: "base" }], ["changes/c-1/restore", {}], ["changes/c-1/retry", {}],
      ])("refuses %s while the same product is being changed by another request", async (action, body) => {
        productBusy = true;
        const res = await callHandler(makeEvent("POST", `/admin/products/p-1/${action}`, {}, body)).finally(() => (productBusy = false));
        expect(res.statusCode).toBe(409);
        expect(JSON.parse(res.body!)).toMatchObject({ error: "product_busy", message: expect.stringContaining("少し待って") });
      });

      it("validates the edit, applies it, records it in the audit log and returns where it reached", async () => {
        editProductMock.mockResolvedValueOnce({
          changeId: "c-1",
          fields: { titleJa: { before: "SEKIRO", after: "ストリートファイター6" } },
          base: { status: "applied" },
          ebay: { status: "regenerating" },
        });
        const res = await callHandler(makeEvent("POST", "/admin/products/p-1/edit", {}, { titleJa: "  ストリートファイター6 " }));
        expect(res.statusCode).toBe(200);
        expect(editProductMock).toHaveBeenCalledWith(
          expect.objectContaining({ tenantId: TENANT_A, actor: "admin@example.com" }),
          "p-1",
          { titleJa: "ストリートファイター6" },
        );
        expect(JSON.parse(res.body!)).toMatchObject({ changeId: "c-1", base: { status: "applied" }, ebay: { status: "regenerating" } });
        expect(recordAuditLogMock).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ action: "product_edited", entityId: "p-1", after: { changeId: "c-1", fields: ["titleJa"], base: "applied", ebay: "regenerating" } }),
        );
      });

      it("refuses an invalid edit (400, Japanese reason) without touching anything", async () => {
        const res = await callHandler(makeEvent("POST", "/admin/products/p-1/edit", {}, { titleEn: "x".repeat(81) }));
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body!)).toMatchObject({ error: "invalid_edit", message: expect.stringContaining("80文字以内") });
        expect(editProductMock).not.toHaveBeenCalled();
      });

      it("maps edit errors to 404 and 409, and writes no audit entry for an edit that changed nothing", async () => {
        const { ProductEditError } = await import("./product-edit.js");
        editProductMock.mockRejectedValueOnce(new ProductEditError("product_not_found", "商品が見つかりません。"));
        expect((await callHandler(makeEvent("POST", "/admin/products/x/edit", {}, { priceJpy: 100 }))).statusCode).toBe(404);
        editProductMock.mockRejectedValueOnce(new ProductEditError("no_draft", "英語の下書きがまだありません。"));
        expect((await callHandler(makeEvent("POST", "/admin/products/p-1/edit", {}, { titleEn: "x" }))).statusCode).toBe(409);
        recordAuditLogMock.mockClear();
        editProductMock.mockResolvedValueOnce({ changeId: null, fields: {} });
        expect((await callHandler(makeEvent("POST", "/admin/products/p-1/edit", {}, { priceJpy: 100 }))).statusCode).toBe(200);
        expect(recordAuditLogMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "product_edited" }));
      });

      it("queues one eBay update per edit, carrying the edit so its result is recorded", async () => {
        editProductMock.mockImplementationOnce(async (deps: { enqueueEbayUpdate: (p: string, c: string | null) => Promise<void> }) => {
          await deps.enqueueEbayUpdate("p-1", "c-1");
          await deps.enqueueEbayUpdate("p-1", null);
          return { changeId: "c-1", fields: { titleEn: { before: "a", after: "b" } }, ebay: { status: "queued" } };
        });
        await callHandler(makeEvent("POST", "/admin/products/p-1/edit", {}, { titleEn: "b" }));
        expect(enqueueMock).toHaveBeenCalledWith(
          "ebay-sync-url",
          { type: "ebay_update", tenantId: TENANT_A, productId: "p-1", changeId: "c-1" },
          `${TENANT_A}:ebay-update:p-1:change-c-1`,
        );
        expect(enqueueMock).toHaveBeenCalledWith(
          "ebay-sync-url",
          { type: "ebay_update", tenantId: TENANT_A, productId: "p-1" },
          expect.stringMatching(new RegExp(`^${TENANT_A}:ebay-update:p-1:edit-\\d+$`)),
        );
      });

      it("reports BASE as not connected instead of connecting to nothing", async () => {
        listConnectedAccountIdsMock.mockResolvedValueOnce([]);
        editProductMock.mockImplementationOnce(async (deps: { baseItem: (id: string) => Promise<unknown> }) => {
          expect(await deps.baseItem("100000002")).toBeNull();
          return { changeId: null, fields: {} };
        });
        await callHandler(makeEvent("POST", "/admin/products/p-1/edit", {}, { titleJa: "x" }));
        expect(editProductMock).toHaveBeenCalled();
      });

      it("answers 503 feature_not_ready (not a database error) before the V2 migration is applied", async () => {
        listProductChangesMock.mockRejectedValueOnce(Object.assign(new Error('relation "product_changes" does not exist'), { code: "42P01" }));
        const res = await callHandler(makeEvent("GET", "/admin/products/p-1/changes"));
        expect(res.statusCode).toBe(503);
        const out = JSON.parse(res.body!);
        expect(out.error).toBe("feature_not_ready");
        expect(out.message).toContain("準備中");
        expect(res.body).not.toContain("relation");
      });

      it("lists a product's edits and retries one", async () => {
        listProductChangesMock.mockResolvedValueOnce([{ id: "c-1", targets: [{ channel: "base", status: "failed" }] }]);
        const list = await callHandler(makeEvent("GET", "/admin/products/p-1/changes"));
        expect(list.statusCode).toBe(200);
        expect(listProductChangesMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, "p-1");
        expect(JSON.parse(list.body!).changes).toHaveLength(1);

        retryProductChangeMock.mockResolvedValueOnce({ changeId: "c-1", fields: {}, base: { status: "applied" } });
        const retry = await callHandler(makeEvent("POST", "/admin/products/p-1/changes/c-1/retry"));
        expect(retry.statusCode).toBe(200);
        expect(retryProductChangeMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), "c-1");
        expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "product_edit_retried" }));

        const { ProductEditError } = await import("./product-edit.js");
        retryProductChangeMock.mockRejectedValueOnce(new ProductEditError("not_retryable", "やり直せるのは…"));
        expect((await callHandler(makeEvent("POST", "/admin/products/p-1/changes/c-1/retry"))).statusCode).toBe(409);
      });
    });

    describe("new listing (V2 直接出品)", () => {
      const ID = "33333333-3333-3333-3333-333333333333";
      const row = {
        id: ID,
        tenantId: TENANT_A,
        status: "draft",
        target: "both",
        titleJa: "",
        descriptionJa: "",
        conditionKey: null,
        priceJpy: null,
        stock: 1,
        costJpy: null,
        photos: [`${TENANT_A}/${ID}/a.jpg`],
        baseItemId: null,
        imagesAdded: 0,
        productId: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      it("starts, shows (with photo links and what is missing), saves and lists listings for the caller's own shop", async () => {
        startNewListingMock.mockResolvedValueOnce(row);
        const created = await callHandler(makeEvent("POST", "/admin/new-listings"));
        expect(created.statusCode).toBe(201);
        expect(startNewListingMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }));
        expect(JSON.parse(created.body!).listing).toMatchObject({ id: ID, editable: true });

        getNewListingMock.mockResolvedValueOnce(row);
        const shown = JSON.parse((await callHandler(makeEvent("GET", `/admin/new-listings/${ID}`))).body!);
        expect(getNewListingMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, ID);
        expect(shown.listing.photoUrls).toEqual([`https://storage.test/${TENANT_A}/${ID}/a.jpg`]);
        expect(shown.listing.problems.map((p: { field: string }) => p.field)).toEqual(["titleJa", "conditionKey", "priceJpy"]);

        saveNewListingMock.mockResolvedValueOnce({ ...row, titleJa: "名前" });
        const saved = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}`, {}, { titleJa: " 名前 " }));
        expect(saved.statusCode).toBe(200);
        expect(saveNewListingMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), ID, { titleJa: "名前" });

        // A photo of another shop is refused before anything is saved.
        saveNewListingMock.mockClear();
        const foreign = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}`, {}, { photos: [`other/${ID}/a.jpg`] }));
        expect(foreign.statusCode).toBe(400);
        expect(saveNewListingMock).not.toHaveBeenCalled();

        listNewListingsMock.mockResolvedValueOnce([row]);
        const list = JSON.parse((await callHandler(makeEvent("GET", "/admin/new-listings"))).body!);
        expect(listNewListingsMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, 30);
        expect(list.listings).toHaveLength(1);
        expect(list.listings[0].photoUrls).toBeUndefined();
      });

      it("publishes, records it in the audit log, and answers a refusal with its reason", async () => {
        publishNewListingMock.mockResolvedValueOnce({ status: "published", productId: "p-9", ebay: "drafting" });
        recordAuditLogMock.mockClear();
        const res = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/publish`));
        expect(res.statusCode).toBe(200);
        expect(publishNewListingMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), ID);
        expect(recordAuditLogMock).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ action: "product_listed_from_app", entityId: "p-9", after: { newListingId: ID, ebay: "drafting" } }),
        );

        // Carrying on is not an event worth a log line.
        recordAuditLogMock.mockClear();
        publishNewListingMock.mockResolvedValueOnce({ status: "continuing", imagesAdded: 2, photoCount: 5 });
        expect(JSON.parse((await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/publish`))).body!)).toMatchObject({ status: "continuing" });
        expect(recordAuditLogMock).not.toHaveBeenCalled();

        const { NewListingError } = await import("./new-listing.js");
        publishNewListingMock.mockRejectedValueOnce(new NewListingError("invalid", "商品名を入力してください。", [{ field: "titleJa", message: "商品名を入力してください。" }]));
        const invalid = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/publish`));
        expect(invalid.statusCode).toBe(400);
        expect(JSON.parse(invalid.body!)).toMatchObject({ error: "invalid", problems: [{ field: "titleJa" }] });
        publishNewListingMock.mockRejectedValueOnce(new NewListingError("base_quota", "上限"));
        expect((await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/publish`))).statusCode).toBe(429);
        publishNewListingMock.mockRejectedValueOnce(new NewListingError("product_limit", "上限"));
        expect((await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/publish`))).statusCode).toBe(409);
      });

      describe("photo draft (写真から下書き)", () => {
        const analysis = {
          draft: {
            kind: "media",
            facts: {
              itemType: { value: "ゲームソフト", evidence: "label", known: true },
              brand: { value: "CAPCOM", evidence: "label", known: true },
              model: { value: null, evidence: "none", known: false },
              color: { value: null, evidence: "none", known: false },
              material: { value: null, evidence: "none", known: false },
              size: { value: null, evidence: "none", known: false },
            },
            condition: { grade: "good", known: false, visibleFlaws: ["ケースに小さな傷"] },
            observationsJa: ["ディスクとケースが写っています"],
            baseTitleJa: "PS4 ストリートファイター6",
            baseDescriptionJa: "PS4用ソフトです。",
            ebayTitleEn: "Street Fighter 6 PS4",
            ebayDescriptionEn: "PS4 game.",
            questions: [{ field: "condition", question: "ディスクの傷はありますか?" }],
            corrections: [],
          },
          skippedPhotos: 0,
          overLimit: 0,
        };

        it("sends short-lived links to the listing's own photos, settles the AI use, and returns words only", async () => {
          getNewListingMock.mockResolvedValueOnce(row);
          signedReadUrlsMock.mockClear();
          analyzeProductPhotosMock.mockResolvedValueOnce(analysis);
          recordAuditLogMock.mockClear();
          const res = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`, {}, { notes: " 動作確認済み " }));
          expect(res.statusCode).toBe(200);
          expect(signedReadUrlsMock).toHaveBeenCalledWith([`${TENANT_A}/${ID}/a.jpg`], 600);
          expect(admitAiProcessingMock).toHaveBeenCalledWith(fakeDb, TENANT_A, expect.objectContaining({ plan: "standard" }), process.env);
          expect(createPlatformAiClientMock).toHaveBeenCalledWith(fakeDb, process.env, expect.objectContaining({ plan: "standard" }), "photo");
          expect(analyzeProductPhotosMock).toHaveBeenCalledWith(expect.anything(), {
            photoUrls: [`https://storage.test/${TENANT_A}/${ID}/a.jpg`],
            photoUrlHosts: ["storage.test"],
            sellerNotes: "動作確認済み",
          });
          expect(settleAiCallsMock).toHaveBeenCalled();
          const { draft } = JSON.parse(res.body!);
          expect(draft).toMatchObject({
            titleJa: "PS4 ストリートファイター6",
            descriptionJa: "PS4用ソフトです。",
            visibleFlaws: ["ケースに小さな傷"],
            questions: [{ field: "condition", question: "ディスクの傷はありますか?" }],
            known: { itemType: "ゲームソフト", brand: "CAPCOM" },
          });
          // The condition and price stay the seller's: no grade or price is returned.
          expect(draft).not.toHaveProperty("conditionKey");
          expect(draft).not.toHaveProperty("priceJpy");
          expect(recordAuditLogMock.mock.calls.at(-1)?.[1]).toMatchObject({ action: "listing_photo_draft_made", entityId: ID, tenantId: TENANT_A });
        });

        it("asks for a photo first, and never reserves AI use for a listing without one or of another shop", async () => {
          admitAiProcessingMock.mockClear();
          analyzeProductPhotosMock.mockClear();
          getNewListingMock.mockResolvedValueOnce({ ...row, photos: [] });
          const none = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`));
          expect(none.statusCode).toBe(400);
          expect(JSON.parse(none.body!).message).toContain("写真");
          getNewListingMock.mockResolvedValueOnce(null);
          expect((await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`))).statusCode).toBe(404);
          expect(getNewListingMock.mock.calls.at(-1)?.slice(1)).toEqual([TENANT_A, ID]);
          const long = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`, {}, { notes: "あ".repeat(501) }));
          expect(long.statusCode).toBe(400);
          getNewListingMock.mockResolvedValueOnce({ ...row, baseItemId: "123" });
          expect((await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`))).statusCode).toBe(409);
          expect(admitAiProcessingMock).not.toHaveBeenCalled();
          expect(analyzeProductPhotosMock).not.toHaveBeenCalled();
        });

        it("gives the use back when the AI is busy or its answer cannot be read, and refuses past the plan's limit", async () => {
          getNewListingMock.mockResolvedValueOnce(row);
          releaseAiProcessingMock.mockClear();
          analyzeProductPhotosMock.mockRejectedValueOnce(new FakeAiCapacityError("busy", new Date("2026-12-20T03:01:00.000Z")));
          const busy = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`));
          expect(busy.statusCode).toBe(429);
          expect(JSON.parse(busy.body!)).toMatchObject({ error: "ai_capacity", reason: "busy" });
          expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION);

          getNewListingMock.mockResolvedValueOnce(row);
          releaseAiProcessingMock.mockClear();
          analyzeProductPhotosMock.mockRejectedValueOnce(new FakePhotoAnalysisValidationError("bad"));
          const unreadable = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`));
          expect(unreadable.statusCode).toBe(502);
          expect(JSON.parse(unreadable.body!).error).toBe("ai_unreadable");
          expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, AI_RESERVATION);

          // No AI key on the Worker yet: a clear "not ready" answer, nothing reserved.
          getNewListingMock.mockResolvedValueOnce(row);
          admitAiProcessingMock.mockClear();
          createPlatformAiClientMock.mockImplementationOnce(() => {
            throw new Error("GEMINI_API_KEY is required for AI");
          });
          const notReady = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`));
          expect(notReady.statusCode).toBe(503);
          expect(JSON.parse(notReady.body!)).toMatchObject({ error: "ai_not_configured", message: expect.stringContaining("準備中") });
          expect(admitAiProcessingMock).not.toHaveBeenCalled();

          getNewListingMock.mockResolvedValueOnce(row);
          analyzeProductPhotosMock.mockClear();
          admitAiProcessingMock.mockResolvedValueOnce({ ok: false, reason: "monthly_limit" });
          const limited = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photo-draft`));
          expect(limited.statusCode).toBe(429);
          expect(JSON.parse(limited.body!)).toMatchObject({ error: "ai_quota_exceeded", reason: "monthly_limit" });
          expect(analyzeProductPhotosMock).not.toHaveBeenCalled();
        });
      });

      it("gives photo slots, discards, and refuses malformed ids", async () => {
        newListingPhotoSlotsMock.mockResolvedValueOnce([{ path: "p", token: "t", signedUrl: "u" }]);
        const slots = await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/photos`, {}, { count: 1 }));
        expect(slots.statusCode).toBe(200);
        expect(newListingPhotoSlotsMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), ID, 1);

        discardListingMock.mockResolvedValueOnce(undefined);
        expect((await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/discard`))).statusCode).toBe(200);
        expect(discardListingMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), ID);

        expect((await callHandler(makeEvent("GET", "/admin/new-listings/not-a-uuid"))).statusCode).toBe(404);
        expect((await callHandler(makeEvent("POST", `/admin/new-listings/${ID}/publish/extra`))).statusCode).toBe(404);
        expect((await callHandler(makeEvent("DELETE", `/admin/new-listings/${ID}`))).statusCode).toBe(404);
      });
    });

    it("adds a photo to the shop's own product and records it, and passes a refusal on in the seller's words", async () => {
      const { ProductEditError } = await import("./product-edit.js");
      const at = (step: string, body: unknown) => callHandler(makeEvent("POST", `/admin/products/p1/photos/${step}`, {}, body));
      productPhotoSlotsMock.mockResolvedValueOnce([{ path: "p", token: "t" }]);
      expect(JSON.parse((await at("slots", { count: 2 })).body!)).toEqual({ slots: [{ path: "p", token: "t" }] });
      expect(productPhotoSlotsMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), "p1", 2);

      const body = { seen: ["https://b/1.jpg"], path: "p" };
      addProductPhotoMock.mockResolvedValueOnce({ images: ["https://b/1.jpg", "https://b/2.jpg"], ebay: "queued" });
      expect((await at("add", body)).statusCode).toBe(200);
      expect(addProductPhotoMock).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), "p1", body);
      expect(recordAuditLogMock).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ tenantId: TENANT_A, action: "product_photo_added", entityId: "p1", before: { photos: 1 }, after: { photos: 2, ebay: "queued" } }),
      );

      addProductPhotoMock.mockRejectedValueOnce(new ProductEditError("photo_not_added", "BASE に写真を足せませんでした"));
      const refused = await at("add", body);
      expect(refused.statusCode).toBe(409);
      expect(JSON.parse(refused.body!)).toEqual({ error: "photo_not_added", message: "BASE に写真を足せませんでした" });
      expect(recordAuditLogMock.mock.calls.filter((c) => (c[1] as { action: string }).action === "product_photo_added")).toHaveLength(1);
    });

    it("archives a sold product and records it in the audit log", async () => {
      archiveProductMock.mockResolvedValueOnce({ ok: true, alreadyArchived: false });
      recordAuditLogMock.mockClear();
      const res = await callHandler(makeEvent("POST", "/admin/products/p-1/archive"));
      expect(res.statusCode).toBe(200);
      expect(archiveProductMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, "p-1");
      expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "product_archived", entityId: "p-1" }));
    });

    it("refuses (409) to archive a product that is still for sale", async () => {
      archiveProductMock.mockResolvedValueOnce({ ok: false, error: "product_still_for_sale", quantity: 2 });
      const res = await callHandler(makeEvent("POST", "/admin/products/p-1/archive"));
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body!)).toMatchObject({ error: "product_still_for_sale", quantity: 2 });
    });

    it("unarchives only within the plan's managed-product limit", async () => {
      unarchiveProductMock.mockResolvedValueOnce({ ok: false, error: "product_quota_exceeded", used: 500, limit: 500 });
      const res = await callHandler(makeEvent("POST", "/admin/products/p-1/unarchive"));
      expect(res.statusCode).toBe(409);
      expect(unarchiveProductMock).toHaveBeenCalledWith(expect.anything(), TENANT_A, "p-1", 1500);

      unarchiveProductMock.mockResolvedValueOnce({ ok: true, restoredStatus: "sold_out", countsTowardLimit: true });
      const ok = await callHandler(makeEvent("POST", "/admin/products/p-1/unarchive"));
      expect(ok.statusCode).toBe(200);
      expect(JSON.parse(ok.body!)).toEqual({ status: "sold_out" });
    });

    it("404s archiving a product of another tenant", async () => {
      archiveProductMock.mockResolvedValueOnce({ ok: false, error: "not_found" });
      const res = await callHandler(makeEvent("POST", "/admin/products/other/archive"));
      expect(res.statusCode).toBe(404);
    });

    it("GET /admin/usage is blocked (402) when the tenant isn't active, like every other non-billing route", async () => {
      getTenantBillingStatusMock.mockResolvedValue({ plan: "standard", status: "pending_payment", stripeCustomerId: null });

      const res = await callHandler(makeEvent("GET", "/admin/usage"));

      expect(res.statusCode).toBe(402);
    });
  });

  describe("operator dashboard (/admin/ops/*)", () => {
    const OPERATOR_EMAIL = "operator@example.com";
    function opsEvent(method: string, path: string, body?: unknown, email = OPERATOR_EMAIL) {
      return makeEvent(method, path, {}, body, { email, "custom:tenant_id": TENANT_A });
    }

    it("403s every /admin/ops/* route when OPERATOR_EMAIL isn't configured", async () => {
      fakeDb = createFakeDb([]);
      const res = await callHandler(opsEvent("GET", "/admin/ops/tenants"));

      expect(res.statusCode).toBe(403);
      expect(listTenantsOpsSummaryMock).not.toHaveBeenCalled();
    });

    it("403s a caller whose email doesn't match the configured operator", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);
      const res = await callHandler(opsEvent("GET", "/admin/ops/tenants", undefined, "someone-else@example.com"));

      expect(res.statusCode).toBe(403);
    });

    it("GET /admin/ops/tenants returns the cross-tenant summary for the operator", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      listTenantsOpsSummaryMock.mockResolvedValueOnce([
        { id: "tenant-b", name: "Shop B", plan: "standard", status: "active", contactEmail: "b@example.com", unresolvedErrorCount24h: 2, isolatedChannels: ["ebay"], lastActivityAt: null },
      ]);
      fakeDb = createFakeDb([]);

      const res = await callHandler(opsEvent("GET", "/admin/ops/tenants"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).tenants).toHaveLength(1);
      expect(listTenantsOpsSummaryMock).toHaveBeenCalledWith(fakeDb);
    });

    describe("控え (/admin/ops/backup)", () => {
      const calls = [
        ["GET", "/admin/ops/backup"],
        ["GET", "/admin/ops/backup/orders"],
        ["POST", "/admin/ops/backup"],
      ] as const;

      it("is for the operator alone: every shop's data is in it", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([]);
        readBackupPageMock.mockClear();
        recordBackupSavedMock.mockClear();
        for (const [method, path] of calls) {
          expect((await callHandler(opsEvent(method, path, { rows: 3 }, "someone-else@example.com"))).statusCode, path).toBe(403);
        }
        expect(readBackupPageMock).not.toHaveBeenCalled();
        expect(recordBackupSavedMock).not.toHaveBeenCalled();
      });

      it("gives children before parents, and the pages of known tables only", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([]);
        readBackupPageMock.mockResolvedValue({ rows: ['{"id":1}'], next: null });
        const plan = await callHandler(opsEvent("GET", "/admin/ops/backup"));
        expect(JSON.parse(plan.body!)).toEqual({ format: "f/1", tables: ["orders", "tenants"], lastSavedAt: null });
        expect((await callHandler(opsEvent("GET", "/admin/ops/backup/signup_verifications"))).statusCode).toBe(404);
        const bad = opsEvent("GET", "/admin/ops/backup/orders");
        bad.queryStringParameters = { after: "not json" };
        expect((await callHandler(bad)).statusCode).toBe(400);
        const page = await callHandler(opsEvent("GET", "/admin/ops/backup/orders"));
        expect(JSON.parse(page.body!)).toEqual({ rows: ['{"id":1}'], next: null });
      });

      it("remembers when it was saved, not a number that is none", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([]);
        recordBackupSavedMock.mockClear();
        for (const rows of ["3", 0, -1, 1.5, null]) {
          expect((await callHandler(opsEvent("POST", "/admin/ops/backup", { rows }))).statusCode, String(rows)).toBe(400);
        }
        expect(recordBackupSavedMock).not.toHaveBeenCalled();
        expect((await callHandler(opsEvent("POST", "/admin/ops/backup", { rows: 3 }))).statusCode).toBe(200);
        expect(recordBackupSavedMock).toHaveBeenCalledWith(expect.anything(), 3, OPERATOR_EMAIL);
      });
    });

    describe("DELETE /admin/ops/tenants/{id}", () => {
      it("deletes the Supabase auth user and the pending tenant row for a signup that never paid", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([[{ id: "tenant-c", status: "pending_payment", authUserId: "auth-user-c" }]]);

        const res = await callHandler(opsEvent("DELETE", "/admin/ops/tenants/tenant-c"));

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body!)).toEqual({ deleted: true });
        expect(deleteTenantUserMock).toHaveBeenCalledWith("auth-user-c");
        expect(deletePendingTenantMock).toHaveBeenCalledWith(fakeDb, "tenant-c");
        // Recorded with tenantId: null, not "tenant-c" -- that tenant row no longer exists by
        // this point, and audit_log.tenant_id has no ON DELETE CASCADE (see handler.ts's own
        // comment on this route), so an FK'd tenantId here would fail the same way the delete
        // itself would without first clearing this tenant's own audit_log rows.
        expect(recordAuditLogMock).toHaveBeenCalledWith(
          fakeDb,
          expect.objectContaining({ tenantId: null, entityId: "tenant-c", action: "pending_tenant_deleted" }),
        );
      });

      it("404s for a tenant id that doesn't exist", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([[]]);

        const res = await callHandler(opsEvent("DELETE", "/admin/ops/tenants/does-not-exist"));

        expect(res.statusCode).toBe(404);
        expect(deletePendingTenantMock).not.toHaveBeenCalled();
      });

      it("409s (never deletes) a tenant that already completed Stripe Checkout", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([[{ id: "tenant-b", status: "active", authUserId: "auth-user-b" }]]);

        const res = await callHandler(opsEvent("DELETE", "/admin/ops/tenants/tenant-b"));

        expect(res.statusCode).toBe(409);
        expect(deleteTenantUserMock).not.toHaveBeenCalled();
        expect(deletePendingTenantMock).not.toHaveBeenCalled();
      });

      it("still deletes the pending tenant row when the Supabase user is already gone", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([[{ id: "tenant-c", status: "pending_payment", authUserId: "auth-user-c" }]]);
        deleteTenantUserMock.mockResolvedValueOnce(undefined); // deleteTenantUser itself tolerates "already gone"

        const res = await callHandler(opsEvent("DELETE", "/admin/ops/tenants/tenant-c"));

        expect(res.statusCode).toBe(200);
        expect(deletePendingTenantMock).toHaveBeenCalledWith(fakeDb, "tenant-c");
      });

      it("403s a non-operator caller instead of deleting anything", async () => {
        process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
        fakeDb = createFakeDb([[{ id: "tenant-c", status: "pending_payment", authUserId: "auth-user-c" }]]);

        const res = await callHandler(opsEvent("DELETE", "/admin/ops/tenants/tenant-c", undefined, "someone-else@example.com"));

        expect(res.statusCode).toBe(403);
        expect(deletePendingTenantMock).not.toHaveBeenCalled();
      });
    });

    it("GET /admin/ops/tenants/{id}/sync-errors lists unresolved errors for the chosen tenant, not the caller's own", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);
      listSyncErrorsMock.mockResolvedValueOnce([{ id: "err-1", tenantId: "tenant-b" }]);

      const res = await callHandler(opsEvent("GET", "/admin/ops/tenants/tenant-b/sync-errors"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).syncErrors).toEqual([{ id: "err-1", tenantId: "tenant-b" }]);
      expect(listSyncErrorsMock).toHaveBeenLastCalledWith(fakeDb, "tenant-b", { resolved: false });
    });

    it("POST /admin/ops/tenants/{id}/sync-errors/{id}/retry re-queues the original job and marks the error resolved", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([
        [{ id: "err-1", jobId: "job-1", tenantId: "tenant-b" }],
        [{ id: "job-1", type: "ebay_update", productId: "product-1", payload: { foo: "bar", tenantId: "victim-tenant", productId: "victim-product", type: "ai_generate" } }],
      ]);

      const res = await callHandler(opsEvent("POST", "/admin/ops/tenants/tenant-b/sync-errors/err-1/retry"));

      expect(res.statusCode).toBe(202);
      expect(enqueueMock).toHaveBeenCalledWith(
        "ebay-sync-url",
        expect.objectContaining({ type: "ebay_update", tenantId: "tenant-b", productId: "product-1", foo: "bar" }),
        expect.stringContaining("tenant-b:retry:err-1:"),
      );
      expect(closeSyncErrorMock).toHaveBeenLastCalledWith(fakeDb, "tenant-b", "err-1");
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ tenantId: "tenant-b", actor: `operator:${OPERATOR_EMAIL}`, action: "sync_error_retried", entityId: "err-1" }),
      );
    });

    it("POST /admin/ops/tenants/{id}/channel-isolation/{channel}/clear resolves that tenant's recent channel errors", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);

      const res = await callHandler(opsEvent("POST", "/admin/ops/tenants/tenant-b/channel-isolation/ebay/clear"));

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ channel: "ebay", cleared: true });
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ tenantId: "tenant-b", actor: `operator:${OPERATOR_EMAIL}`, action: "channel_isolation_cleared", entityId: "ebay" }),
      );
    });

    it("rejects an unknown channel on the isolation-clear route", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);

      const res = await callHandler(opsEvent("POST", "/admin/ops/tenants/tenant-b/channel-isolation/amazon/clear"));

      expect(res.statusCode).toBe(400);
    });

    it("GET /admin/ops/scheduled-runs shows each scheduled route's last success and failure (operator only)", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);
      const res = await callHandler(opsEvent("GET", "/admin/ops/scheduled-runs"));
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!).runs).toEqual([
        { route: "/api/cron/price-guard", lastOkAt: "2026-12-15T12:23:00.000Z", lastErrorAt: null, lastError: null, lastDurationMs: 310, consecutiveFailures: 0 },
      ]);
      const denied = await callHandler(opsEvent("GET", "/admin/ops/scheduled-runs", undefined, "someone-else@example.com"));
      expect(denied.statusCode).toBe(403);
    });

    it("GET /admin/ops/money: what each plan and shop leaves, for the operator only", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);
      const denied = await callHandler(opsEvent("GET", "/admin/ops/money", undefined, "someone-else@example.com"));
      expect(denied.statusCode).toBe(403);
      expect(listCustomerUseMock).not.toHaveBeenCalled();

      const shop = { plan: "standard", status: "active", contracted: true, trialEndsAt: null, products: 1, aiGenerations: 0, aiCostMilliJpy: 0, ebaySyncs: 0, photos: 0, sameShopAs: [] };
      listCustomerUseMock.mockResolvedValue([
        ...Array.from({ length: 250 }, (_, i) => ({ ...shop, id: `t${i}`, name: `店${i}` })),
        { ...shop, id: "same", name: "同じ店", status: "trialing", contracted: false, sameShopAs: ["店1"] },
      ]);
      getScalingPolicyMock.mockResolvedValue({ ...DEFAULT_SCALING_POLICY, activeUpgrades: ["supabase_pro"] });
      measureCapacityAdmissionMock.mockImplementation(async (_db: unknown, plan: string) => ({ slots: plan === "free" ? 40 : 6 }));
      const res = await callHandler(opsEvent("GET", "/admin/ops/money"));
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body!);
      // The totals count every shop; the list starts with the one to look at.
      expect(body).toMatchObject({ customersTotal: 251, serversJpy: 4000, capacity: { standardSlots: 6, freeSlots: 40 }, unpaid: { customers: 1 } });
      expect(body.total.customers).toBe(250);
      expect(body.customers).toHaveLength(200);
      expect(body.customers[0]).toMatchObject({ id: "same", signs: ["same_shop"], sameShopAs: ["店1"] });

      // The capacity could not be measured: the rest is still shown, and it is not called 0.
      measureCapacityAdmissionMock.mockRejectedValue(new Error("no"));
      expect(JSON.parse((await callHandler(opsEvent("GET", "/admin/ops/money"))).body!).capacity).toBeNull();
      getScalingPolicyMock.mockReset();
    });

    it("GET /admin/ops/scaling returns the policy, recent decisions and the upgrade guide (operator only)", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);
      getScalingPolicyMock.mockResolvedValueOnce(DEFAULT_SCALING_POLICY);
      getScalingHistoryMock.mockResolvedValueOnce([{ takenOn: "2026-12-07", readings: {}, decision: { action: "none" } }]);

      const res = await callHandler(opsEvent("GET", "/admin/ops/scaling"));

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body!);
      expect(body.policy).toEqual(DEFAULT_SCALING_POLICY);
      expect(body.latest).toMatchObject({ takenOn: "2026-12-07" });
      expect(body.business).toBeNull(); // that day was recorded before members were counted
      expect(body.serviceState).toEqual(SERVICE_NORMAL);
      expect(body.upgradeOptions.map((o: { id: string }) => o.id)).toEqual(expect.arrayContaining(["supabase_pro", "cloudflare_workers_paid"]));

      const denied = await callHandler(opsEvent("GET", "/admin/ops/scaling", undefined, "someone-else@example.com"));
      expect(denied.statusCode).toBe(403);
    });

    it("PATCH /admin/ops/scaling-policy rejects an invalid policy and saves nothing", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);
      getScalingPolicyMock.mockResolvedValueOnce(DEFAULT_SCALING_POLICY);

      const res = await callHandler(opsEvent("PATCH", "/admin/ops/scaling-policy", { approvedMonthlyBudgetJpy: -1, surprise: true }));

      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!).error).toBe("invalid_scaling_policy");
      expect(setScalingPolicyMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).not.toHaveBeenCalled();
    });

    it("PATCH /admin/ops/scaling-policy merges onto the current policy, saves it and audits before/after", async () => {
      process.env.OPERATOR_EMAIL = OPERATOR_EMAIL;
      fakeDb = createFakeDb([]);
      getScalingPolicyMock.mockResolvedValueOnce(DEFAULT_SCALING_POLICY);
      setScalingPolicyMock.mockImplementationOnce(async (_db: unknown, p: unknown) => p);

      const res = await callHandler(opsEvent("PATCH", "/admin/ops/scaling-policy", { approvedMonthlyBudgetJpy: 5000 }));

      expect(res.statusCode).toBe(200);
      const saved = { ...DEFAULT_SCALING_POLICY, approvedMonthlyBudgetJpy: 5000 };
      expect(JSON.parse(res.body!).policy).toEqual(saved);
      expect(setScalingPolicyMock).toHaveBeenCalledWith(fakeDb, saved, expect.any(String));
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ tenantId: null, action: "scaling_policy_updated", before: DEFAULT_SCALING_POLICY, after: saved }),
      );
    });
  });
});

describe("a caller who is turned away", () => {
  const refusedWith = async (refusal: string) => {
    verifyBearerTokenMock.mockRejectedValueOnce(Object.assign(new Error("secret detail"), { refusal }));
    const res = (await handler(makeEvent("GET", "/admin/products"))) as { statusCode: number; body: string };
    expect(res.body).not.toContain("secret detail");
    return [res.statusCode, (JSON.parse(res.body) as { error: string }).error];
  };

  it("is asked to sign in again only when that helps", async () => {
    expect(await refusedWith("sign_in")).toEqual([401, "sign_in_required"]);
    expect(await refusedWith("unavailable")).toEqual([503, "sign_in_unavailable"]);
  });

  it("without a shop is refused, never given another one", async () => {
    const res = (await handler(makeEvent("GET", "/admin/products", {}, undefined, { email: "x@example.com" }))) as { statusCode: number; body: string };
    expect([res.statusCode, res.body]).toEqual([403, '{"error":"missing_tenant_claim"}']);
  });
});

describe("missingChannelConfig", () => {
  it("lists the app credentials and, for BASE/Shopify, the redirect URI that are not set", () => {
    expect(missingChannelConfig("base", {})).toEqual(["BASE_APP_CREDENTIALS", "BASE_OAUTH_REDIRECT_URI"]);
    expect(missingChannelConfig("ebay", { EBAY_APP_CREDENTIALS: " " })).toEqual(["EBAY_APP_CREDENTIALS"]);
    expect(missingChannelConfig("shopify", { SHOPIFY_APP_CREDENTIALS: "{}", SHOPIFY_OAUTH_REDIRECT_URI: "https://x" })).toEqual([]);
    expect(missingChannelConfig("ebay", { EBAY_APP_CLIENT_ID: "cid", EBAY_APP_CLIENT_SECRET: "sec" })).toEqual([]);
    expect(missingChannelConfig("base", { BASE_APP_CLIENT_ID: "cid" })).toEqual(["BASE_OAUTH_REDIRECT_URI"]);
    expect(missingChannelConfig("ebay", { EBAY_APP_SANDBOX: "true" })).toEqual(["EBAY_APP_CREDENTIALS"]);
  });
});

describe("checkoutTrialData", () => {
  const now = new Date("2027-01-01T00:00:00Z");

  it("keeps the original 30-day trial for a legacy pending_payment tenant", () => {
    expect(checkoutTrialData({ status: "pending_payment", trialEndsAt: null }, now)).toEqual({ trial_period_days: 30 });
  });

  it("never asks Stripe for a trial_end under its 48h minimum, even with less trial left", () => {
    const trialEndsAt = new Date(now.getTime() + 60 * 60 * 1000);
    expect(checkoutTrialData({ status: "trialing", trialEndsAt }, now)).toEqual({
      trial_end: Math.floor((now.getTime() + 49 * 60 * 60 * 1000) / 1000),
    });
  });

  it("returns no trial once the trial is over", () => {
    expect(checkoutTrialData({ status: "trialing", trialEndsAt: now }, now)).toBeUndefined();
  });
});
