import { EbayApiError, EbayPartialUpdateRolledBackError, ListingFeeTooHighError, type EbayAdapter } from "@ai-ec/adapter-ebay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  productId: "p1",
  channel: "ebay",
  recommendedBuffer: 0,
  salesPerDay: 0,
  windowDays: 7,
  pollIntervalMinutes: 1,
  confidenceScore: 100,
  riskMultiplier: 1,
});

const detectInventoryAnomalyMock = vi.fn().mockResolvedValue({
  productId: "p1",
  anomalous: false,
  reasons: [],
  windowMinutes: 60,
  saleEventCount: 0,
  maxSingleSaleQuantity: 0,
});
const predictStockoutRiskMock = vi.fn().mockResolvedValue({
  productId: "p1",
  daysUntilStockout: null,
  highRisk: false,
  salesPerDay: 0,
  currentQuantity: 5,
  windowDays: 7,
});
const isChannelIsolatedMock = vi.fn().mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
const getTenantBillingStatusMock = vi.fn().mockResolvedValue({ plan: "standard" });
// Defaults to "quota available" so every pre-existing test (none of which cares about
// eBay-sync quota) keeps passing unaffected -- tests that specifically exercise the quota
// gate override this per-test.
const tryReserveMonthlyEbaySyncMock = vi.fn().mockResolvedValue(true);
const releaseMonthlyEbaySyncReservationMock = vi.fn().mockResolvedValue(undefined);

const getOrderByIdMock = vi.fn();
const getSyncJobByIdempotencyKeyMock = vi.fn().mockResolvedValue(undefined);
const markEbayTrackingSyncedMock = vi.fn().mockResolvedValue(undefined);
const markSyncJobCompletedMock = vi.fn().mockResolvedValue(undefined);
const markSyncJobFailedMock = vi.fn().mockResolvedValue(undefined);
const getProfitPolicyMock = vi.fn().mockResolvedValue(null);
const loadGuardProductMock = vi.fn().mockResolvedValue({ priceJpy: 10000, costJpy: 5000, intlShipping: { jpy: 2000 }, domesticShippingJpy: null });
const getFxQuoteMock = vi.fn().mockResolvedValue(null);
const getPricingDefaultsMock = vi.fn().mockResolvedValue({ intlShippingJpy: null, markupBps: null });

vi.mock("@ai-ec/db", async () => ({
  statusAfterFailedSend: () => "status-after-failed-send",
  productMaster: {},
  aiListingDraft: {},
  channelListings: { productId: "productId", channel: "channel" },
  inventoryMaster: {},
  // the real rule: a copy here kept passing after the rule changed
  calculateChannelAvailableQuantity: (await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db")).calculateChannelAvailableQuantity,
  computeSyncConfidence: (...args: unknown[]) => computeSyncConfidenceMock(...args),
  computeDynamicSafetyStock: (...args: unknown[]) => computeDynamicSafetyStockMock(...args),
  detectInventoryAnomaly: (...args: unknown[]) => detectInventoryAnomalyMock(...args),
  priceSwingToAsk: async () => null,
  englishRewriteState: async () => null,
  predictStockoutRisk: (...args: unknown[]) => predictStockoutRiskMock(...args),
  PREEMPTIVE_STOCKOUT_BUFFER: 1,
  isChannelIsolated: (...args: unknown[]) => isChannelIsolatedMock(...args),
  getTenantBillingStatus: (...args: unknown[]) => getTenantBillingStatusMock(...args),
  tryReserveMonthlyEbaySync: (...args: unknown[]) => tryReserveMonthlyEbaySyncMock(...args),
  releaseMonthlyEbaySyncReservation: (...args: unknown[]) => releaseMonthlyEbaySyncReservationMock(...args),
  getOrderById: (...args: unknown[]) => getOrderByIdMock(...args),
  approvedContentKey: (...args: unknown[]) => approvedContentKeyMock(...args),
  REWRITING_AFTER_APPROVAL: "作り直しています",
  CHANGED_AFTER_APPROVAL: "承認したあとに出品内容が変わったため、まだ eBay に出していません。今の内容を確かめてください。",
  resolveTrackingErrors: (...args: unknown[]) => resolveTrackingErrorsMock(...args),
  getSyncJobByIdempotencyKey: (...args: unknown[]) => getSyncJobByIdempotencyKeyMock(...args),
  markEbayTrackingSynced: (...args: unknown[]) => markEbayTrackingSyncedMock(...args),
  markSyncJobCompleted: (...args: unknown[]) => markSyncJobCompletedMock(...args),
  markSyncJobFailed: (...args: unknown[]) => markSyncJobFailedMock(...args),
  getProfitPolicy: (...args: unknown[]) => getProfitPolicyMock(...args),
  getPricingDefaults: (...args: unknown[]) => getPricingDefaultsMock(...args),
  loadGuardProduct: (...args: unknown[]) => loadGuardProductMock(...args),
  settleChangeTarget: (...args: unknown[]) => settleChangeTargetMock(...args),
  listListingTemplates: (...args: unknown[]) => listListingTemplatesMock(...args),
  getEbayListingSetup: (...args: unknown[]) => getEbayListingSetupMock(...args),
}));

const SELLER_SETUP = { merchantLocationKey: "shop-1", fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" };
const getEbayListingSetupMock = vi.fn(async (..._args: unknown[]): Promise<typeof SELLER_SETUP | null> => SELLER_SETUP);

const listListingTemplatesMock = vi.fn().mockResolvedValue([]);

const approvedContentKeyMock = vi.fn().mockResolvedValue("approved-1");
const resolveTrackingErrorsMock = vi.fn().mockResolvedValue(undefined);
const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const settleChangeTargetMock = vi.fn().mockResolvedValue(true);
const enqueueMock = vi.fn().mockResolvedValue(undefined);
const fetchFxRateMock = vi.fn().mockResolvedValue({ fxRateUsdPerJpy: 0.0067, source: "test", fetchedAt: new Date() });
const listConnectedAccountIdsMock = vi.fn().mockResolvedValue(["acct-1"]);
const getValidAccessTokenMock = vi.fn().mockResolvedValue("token");
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const resolveProductSyncErrorsMock = vi.fn().mockResolvedValue(0);
const getAppCredentialsMock = vi.fn().mockResolvedValue({ clientId: "cid", clientSecret: "csecret" });
const getIdempotencyStoreMock = vi.fn((..._args: unknown[]) => ({
  tryClaim: async () => null,
  complete: async () => undefined,
  fail: async () => undefined,
}));
const claimJobsMock = vi.fn().mockResolvedValue([]);
const completeJobMock = vi.fn().mockResolvedValue(undefined);
const failJobMock = vi.fn().mockResolvedValue(undefined);
let handlerFakeDb: ReturnType<typeof createFakeDb>;
const getDbMock = vi.fn(() => handlerFakeDb);
const trackingFulfillmentMock = vi.fn().mockResolvedValue(undefined);
const createEbayAdapterMock = vi.fn(
  (..._args: unknown[]) => ({ createShippingFulfillment: trackingFulfillmentMock, hasShippingFulfillment: async () => false }) as unknown as EbayAdapter,
);
const deferJobMock = vi.fn();
const checkBaseItemMock = vi.fn().mockResolvedValue("ok");
const hasSubrequestBudgetMock = vi.fn((_needed: number) => true);
const measureImageSizeMock = vi.fn(async (_url: string): Promise<{ width: number; height: number } | null> => ({ width: 1280, height: 1280 }));
const checkConditionMock = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "ok", send: _args[3] }));
const refreshEbayBuyerShippingMock = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@ai-ec/lambda-shared", () => ({
  refreshEbayBuyerShipping: (...args: unknown[]) => refreshEbayBuyerShippingMock(...args),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  enqueue: (...args: unknown[]) => enqueueMock(...args),
  getQueueUrls: () => ({ aiGenerate: "ai-generate-url", ebaySync: "ebay-sync-url", inventorySync: "inv-url" }),
  fetchFxRate: (...args: unknown[]) => fetchFxRateMock(...args),
  listConnectedAccountIds: (...args: unknown[]) => listConnectedAccountIdsMock(...args),
  getValidAccessToken: (...args: unknown[]) => getValidAccessTokenMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  recordRepeatedSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  resolveProductSyncErrors: (...args: unknown[]) => resolveProductSyncErrorsMock(...args),
  getDb: () => getDbMock(),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  getIdempotencyStore: (...args: unknown[]) => getIdempotencyStoreMock(...args),
  createEbayAdapter: (...args: unknown[]) => createEbayAdapterMock(...args),
  claimJobs: (...args: unknown[]) => claimJobsMock(...args),
  completeJob: (...args: unknown[]) => completeJobMock(...args),
  failJob: (...args: unknown[]) => failJobMock(...args),
  getFxQuote: (...args: unknown[]) => getFxQuoteMock(...args),
  deferJob: (...args: unknown[]) => deferJobMock(...args),
  checkBaseItemForEbay: (...args: unknown[]) => checkBaseItemMock(...args),
  checkConditionForCategory: (...args: unknown[]) => checkConditionMock(...args),
  BASE_ITEM_HOLD_MESSAGES: { variations: "種類がある商品", not_found: "見つからない", not_connected: "つながりが切れている" },
  hasSubrequestBudget: (needed: number) => hasSubrequestBudgetMock(needed),
  measureImageSize: (url: string) => measureImageSizeMock(url),
}));

const {
  handler,
  publish,
  update,
  PriceGuardHoldError,
  processTrackingUploadRetry,
  resolveEbayImages,
  ImageMeasureDeferredError,
  ConditionNotAllowedError,
  ListingSetupMissingError,
  NoUsableImagesError,
  BaseCheckDeferredError,
  BaseItemHoldError,
  isMissingTable,
  RESOLVED_BY_PUBLISH,
  RESOLVED_BY_UPDATE,
} = await import("./handler.js");
const core = await import("@ai-ec/core");

const TENANT_ID = "tenant-a";

// Photos measure as large unless a test says otherwise (see resolveEbayImages).
beforeEach(() => {
  measureImageSizeMock.mockReset().mockResolvedValue({ width: 1280, height: 1280 });
  hasSubrequestBudgetMock.mockReset().mockReturnValue(true);
});

/** A drizzle-style query chain that resolves to `result` no matter which methods are chained. */
function chain(result: unknown) {
  const self: Record<string, unknown> = {
    from: () => self,
    where: () => self,
    orderBy: () => self,
    limit: () => self,
    then: (resolve: (v: unknown) => void) => resolve(result),
  };
  return self;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double, deliberately untyped like the Database it stands in for
function createFakeDb(selectResults: unknown[]): any {
  let i = 0;
  const setMock = vi.fn(() => ({ where: async () => undefined }));
  return {
    select: () => chain(selectResults[i++]),
    update: vi.fn(() => ({ set: setMock })),
    setMock,
  };
}

const product = {
  id: "p1",
  sku: "base-1",
  sourceChannel: "base",
  priceJpy: 10000,
  contentHash: "hash-1",
  images: ["https://img.example/1.jpg"],
  shippingCostUsdCents: null,
  targetMarginBasisPoints: null,
};
const draft = {
  id: "draft-1",
  titleEn: "Item",
  descriptionHtmlEn: "<p>d</p>",
  suggestedPriceUsd: null,
  categoryCandidates: [{ ebayCategoryId: "1", label: "Cat" }],
  itemSpecifics: {},
  condition: "USED_GOOD",
  sourceContentHash: "hash-1",
};
// The channel_listings row read for the anomaly-detection price baseline. null
// lastSyncedPriceJpy (never synced before) is always non-anomalous.
const listing = { lastSyncedPriceJpy: null };

describe("publish", () => {
  beforeEach(() => {
    recordAuditLogMock.mockClear();
    enqueueMock.mockClear();
    computeSyncConfidenceMock.mockClear();
    computeSyncConfidenceMock.mockResolvedValue({
      channel: "ebay",
      score: 100,
      windowHours: 24,
      successCount: 0,
      failureCount: 0,
      outOfOrderEventCount: 0,
      totalEventCount: 0,
    });
    computeDynamicSafetyStockMock.mockClear();
    computeDynamicSafetyStockMock.mockResolvedValue({
      productId: "p1",
      channel: "ebay",
      recommendedBuffer: 0,
      salesPerDay: 0,
      windowDays: 7,
      pollIntervalMinutes: 1,
      confidenceScore: 100,
      riskMultiplier: 1,
    });
    detectInventoryAnomalyMock.mockClear();
    detectInventoryAnomalyMock.mockResolvedValue({
      productId: "p1",
      anomalous: false,
      reasons: [],
      windowMinutes: 60,
      saleEventCount: 0,
      maxSingleSaleQuantity: 0,
    });
    predictStockoutRiskMock.mockClear();
    predictStockoutRiskMock.mockResolvedValue({
      productId: "p1",
      daysUntilStockout: null,
      highRisk: false,
      salesPerDay: 0,
      currentQuantity: 5,
      windowDays: 7,
    });
    isChannelIsolatedMock.mockClear();
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    fetchFxRateMock.mockClear();
    fetchFxRateMock.mockResolvedValue({ fxRateUsdPerJpy: 0.0067, source: "test", fetchedAt: new Date() });
    getTenantBillingStatusMock.mockClear();
    getTenantBillingStatusMock.mockResolvedValue({ plan: "standard" });
    tryReserveMonthlyEbaySyncMock.mockClear();
    tryReserveMonthlyEbaySyncMock.mockResolvedValue(true);
    releaseMonthlyEbaySyncReservationMock.mockClear();
    releaseMonthlyEbaySyncReservationMock.mockResolvedValue(undefined);
  });

  function ebayAdapter(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      createListing: vi.fn().mockResolvedValue({ externalId: "base-1" }),
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
      ...overrides,
    } as unknown as EbayAdapter;
  }

  it("sends the shop's own ship-from place and policies, and never lists without them", async () => {
    const adapter = ebayAdapter();
    const attempt = () => publish(createFakeDb([[product], [draft], [listing], [{ quantity: 5 }]]), TENANT_ID, adapter, "token", "p1");
    getEbayListingSetupMock.mockResolvedValueOnce(null);
    await expect(attempt()).rejects.toBeInstanceOf(ListingSetupMissingError);
    expect(adapter.createListing).not.toHaveBeenCalled();
    await attempt();
    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ ebay: SELLER_SETUP }));
  });

  it("reads what the shop's eBay shipping setting charges buyers before it decides the price", async () => {
    const adapter = ebayAdapter();
    refreshEbayBuyerShippingMock.mockClear();
    getProfitPolicyMock.mockClear();
    await publish(createFakeDb([[product], [draft], [listing], [{ quantity: 5 }]]), TENANT_ID, adapter, "token", "p1");
    expect(refreshEbayBuyerShippingMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, adapter, "token");
    expect(refreshEbayBuyerShippingMock.mock.invocationCallOrder[0]).toBeLessThan(getProfitPolicyMock.mock.invocationCallOrder[0]!);
  });

  it("does not list a BASE item with variations, and never lists one BASE could not be asked about", async () => {
    const adapter = ebayAdapter();
    const attempt = () => publish(createFakeDb([[product], [draft], [listing], [{ quantity: 5 }]]), TENANT_ID, adapter, "token", "p1");
    checkBaseItemMock.mockResolvedValueOnce("variations");
    await expect(attempt()).rejects.toBeInstanceOf(BaseItemHoldError);
    checkBaseItemMock.mockResolvedValueOnce("quota");
    await expect(attempt()).rejects.toBeInstanceOf(BaseCheckDeferredError);

    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    checkBaseItemMock.mockRejectedValueOnce(new Error("BASE API error 500"));
    const failure = await attempt().catch((e: Error) => e.message);
    expect(failure).toContain("BASE の商品を確認できなかった");
    expect(failure).not.toContain("500"); // would count as eBay being unreliable
    logged.mockRestore();

    expect(checkBaseItemMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, "base-1");
    expect(adapter.createListing).not.toHaveBeenCalled();
  });

  it("sends the condition in the category's own scale, and never lists with one the category does not take", async () => {
    const adapter = ebayAdapter();
    const attempt = () => publish(createFakeDb([[product], [draft], [listing], [{ quantity: 5 }]]), TENANT_ID, adapter, "token", "p1");
    checkConditionMock.mockResolvedValueOnce({ status: "not_allowed", allowed: ["NEW"] });
    const refused = await attempt().catch((e: Error) => e);
    expect(refused).toBeInstanceOf(ConditionNotAllowedError);
    expect((refused as Error).message).toContain("商品の状態");
    expect(adapter.createListing).not.toHaveBeenCalled();
    expect(tryReserveMonthlyEbaySyncMock).not.toHaveBeenCalled();

    checkConditionMock.mockResolvedValueOnce({ status: "ok", send: "PRE_OWNED_FAIR" });
    await attempt();
    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ condition: "PRE_OWNED_FAIR" }));
  });

  it("refuses to publish once the tenant's plan eBay-sync quota is exhausted, without ever calling createListing", async () => {
    tryReserveMonthlyEbaySyncMock.mockResolvedValue(false);
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await expect(publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1")).rejects.toThrow(
      /monthly eBay sync limit/,
    );
    expect(adapter.createListing).not.toHaveBeenCalled();
  });

  it("reserves one unit of eBay-sync quota from the tenant's actual plan limit before publishing", async () => {
    getTenantBillingStatusMock.mockResolvedValue({ plan: "pro" });
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(tryReserveMonthlyEbaySyncMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, 30000); // Pro, from the Pricing Registry
    expect(releaseMonthlyEbaySyncReservationMock).not.toHaveBeenCalled();
  });

  it("allows eBay's usual listing fee, or the higher one the seller accepted", async () => {
    const adapter = ebayAdapter({ createListing: vi.fn().mockResolvedValue({ externalId: "base-1", listingFeeUsdCents: 0 }) });
    const attempt = (accepted?: number) => publish(createFakeDb([[product], [draft], [listing], [{ quantity: 5 }]]), TENANT_ID, adapter, "token", "p1", accepted);
    await attempt();
    expect(adapter.createListing).toHaveBeenLastCalledWith("token", expect.objectContaining({ maxListingFeeUsdCents: 35 }));
    expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "ebay_listing_published", after: expect.objectContaining({ listingFeeUsdCents: 0 }) }));
    await attempt(2000);
    expect(adapter.createListing).toHaveBeenLastCalledWith("token", expect.objectContaining({ maxListingFeeUsdCents: 2000 }));
    await attempt(10);
    expect(adapter.createListing).toHaveBeenLastCalledWith("token", expect.objectContaining({ maxListingFeeUsdCents: 35 }));
  });

  it("refunds the reserved eBay-sync quota when the publish call to eBay itself fails", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter({ createListing: vi.fn().mockRejectedValue(new Error("eBay rejected it")) });

    await expect(publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1")).rejects.toThrow(
      "eBay rejected it",
    );
    expect(releaseMonthlyEbaySyncReservationMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID);
  });

  it("withholds the freshly-computed dynamic safety stock buffer from the quantity pushed to eBay", async () => {
    computeDynamicSafetyStockMock.mockResolvedValue({
      productId: "p1",
      channel: "ebay",
      recommendedBuffer: 2,
      salesPerDay: 1,
      windowDays: 7,
      pollIntervalMinutes: 1,
      confidenceScore: 100,
      riskMultiplier: 1,
    });
    const inventory = { quantity: 5, safetyStockBuffer: 999 }; // stale stored value must be ignored
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ quantity: 3 }));
    expect(computeDynamicSafetyStockMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, "p1", "ebay");
  });

  it("keeps the last unit for sale on eBay after a recent sale", async () => {
    computeDynamicSafetyStockMock.mockResolvedValue({ productId: "p1", channel: "ebay", recommendedBuffer: 1, salesPerDay: 1 / 7, windowDays: 7, pollIntervalMinutes: 1, confidenceScore: 100, riskMultiplier: 1 });
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = { updateListing, getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"), getRequiredItemAspects: vi.fn().mockResolvedValue([]) } as unknown as EbayAdapter;
    const send = (quantity: number) => update(createFakeDb([[product], [draft], [listing], [{ quantity, safetyStockBuffer: 0 }]]), TENANT_ID, adapter, "token", "p1", "base-1");
    await send(1);
    await send(2);
    await send(0);
    expect(updateListing.mock.calls.map((c) => c[2].quantity)).toEqual([1, 1, 0]);
  });

  it("adds the shop's English template for the category to the description sent, never to the draft", async () => {
    listListingTemplatesMock.mockResolvedValueOnce([
      { ebayCategoryId: "", body: "General note." },
      { ebayCategoryId: "1", body: "Ships from Japan." },
    ]);
    const adapter = ebayAdapter();
    await publish(createFakeDb([[product], [draft], [listing], [{ quantity: 1 }]]), TENANT_ID, adapter, "token", "p1");
    expect(listListingTemplatesMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID, "ebay");
    expect(adapter.createListing).toHaveBeenCalledWith(
      "token",
      expect.objectContaining({ descriptionHtmlEn: "<p>d</p><!-- shop-template --><hr><p>Ships from Japan.</p><!-- /shop-template -->" }),
    );
    expect(draft.descriptionHtmlEn).toBe("<p>d</p>");
  });
  it("leaves the shop's BASE search words out of what goes to eBay", async () => {
    const adapter = ebayAdapter();
    const section = (t: string) => `<h2>Ring</h2><h3>Original description (Japanese)</h3><p>${t}</p>`;
    const tags = "Mexico / Taxco / ITALY / 古着 / ホピ / ズニ / ナバホ / 天然石 / etc";
    await publish(createFakeDb([[product], [{ ...draft, descriptionHtmlEn: section(`純銀です。<br><br>${tags}`) }], [listing], [{ quantity: 1 }]]), TENANT_ID, adapter, "token", "p1");
    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ descriptionHtmlEn: section("純銀です。") }));
  });


  it("withholds one extra unit on top of the dynamic buffer for a product predicted to sell out soon", async () => {
    predictStockoutRiskMock.mockResolvedValue({
      productId: "p1",
      daysUntilStockout: 1.5,
      highRisk: true,
      salesPerDay: 2,
      currentQuantity: 3,
      windowDays: 7,
    });
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    // recommendedBuffer 0 (default mock) + 1 preemptive unit = quantity 4, not 5
    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ quantity: 4 }));
  });

  it("does not withhold an extra unit for a product that is not predicted to sell out soon", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ quantity: 5 }));
  });

  it("lists the last unit when the computed buffer exceeds true stock", async () => {
    computeDynamicSafetyStockMock.mockResolvedValue({
      productId: "p1",
      channel: "ebay",
      recommendedBuffer: 5,
      salesPerDay: 5,
      windowDays: 7,
      pollIntervalMinutes: 1,
      confidenceScore: 100,
      riskMultiplier: 1,
    });
    const inventory = { quantity: 1, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ quantity: 1 }));
  });

  it("blocks the publish before calling createListing when an unfillable required item specific is missing", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter({ getRequiredItemAspects: vi.fn().mockResolvedValue(["Brand", "Type"]) });
    // draft.itemSpecifics is {} — Brand gets auto-filled with "Unbranded" (see below), but
    // Type has no standard placeholder and stays genuinely missing.

    await expect(publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1")).rejects.toThrow(
      /: Type$/,
    );
    expect(adapter.createListing).not.toHaveBeenCalled();
  });

  it("publishes once every eBay-required item specific is present", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const draftWithSpecifics = { ...draft, itemSpecifics: { Brand: "Unbranded", Type: "Bracelet" } };
    const adapter = ebayAdapter({ getRequiredItemAspects: vi.fn().mockResolvedValue(["Brand", "Type"]) });

    await publish(createFakeDb([[product], [draftWithSpecifics], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledTimes(1);
  });

  it("uses the merchant's own entries for required item specifics, over the draft's", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const withMerchant = { ...product, merchantAspects: { Type: "Beaded", "Main Stone": "Amethyst" } };
    const draftWithType = { ...draft, itemSpecifics: { Type: "Bracelet" } };
    const adapter = ebayAdapter({ getRequiredItemAspects: vi.fn().mockResolvedValue(["Brand", "Type", "Main Stone"]) });

    await publish(createFakeDb([[withMerchant], [draftWithType], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledWith(
      "token",
      expect.objectContaining({ itemSpecifics: { Brand: "Unbranded", Type: "Beaded", "Main Stone": "Amethyst" } }),
    );
  });

  it("fills a required but unknown Brand with the standard 'Unbranded' placeholder instead of blocking", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const draftWithType = { ...draft, itemSpecifics: { Type: "Bracelet" } }; // Brand still null
    const adapter = ebayAdapter({ getRequiredItemAspects: vi.fn().mockResolvedValue(["Brand", "Type"]) });

    await publish(createFakeDb([[product], [draftWithType], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledWith(
      "token",
      expect.objectContaining({ itemSpecifics: { Brand: "Unbranded", Type: "Bracelet" } }),
    );
  });

  it("passes the draft's condition through instead of hardcoding NEW", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ condition: "USED_GOOD" }));
  });

  it("blocks publish when eBay is isolated, without calling createListing or any other gate", async () => {
    isChannelIsolatedMock.mockResolvedValue({
      channel: "ebay",
      isolated: true,
      reasons: ["an authentication failure was recorded for ebay in the last 15min"],
      windowMinutes: 15,
    });
    const adapter = ebayAdapter();

    await expect(publish({} as never, TENANT_ID, adapter, "token", "p1")).rejects.toThrow(/eBay is currently isolated/);

    expect(adapter.createListing).not.toHaveBeenCalled();
    expect(computeSyncConfidenceMock).not.toHaveBeenCalled();
  });

  it("blocks a new publish when eBay's sync confidence is too low, without calling createListing", async () => {
    computeSyncConfidenceMock.mockResolvedValue({
      channel: "ebay",
      score: 20,
      windowHours: 24,
      successCount: 1,
      failureCount: 4,
      outOfOrderEventCount: 0,
      totalEventCount: 0,
    });
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await expect(publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1")).rejects.toThrow(
      /sync confidence too low/,
    );
    expect(adapter.createListing).not.toHaveBeenCalled();
  });

  it("does not block a new publish on a single transient failure (score 0/100 from 1 failure, no successes yet)", async () => {
    // Confirmed live: computeSyncConfidence's score is successCount/(successCount+failureCount),
    // so one genuine eBay 500 with nothing else in the window computes as a literal 0 -- gating
    // on score alone would pause every new publish for the full 24h window with no way to
    // self-heal, since a blocked attempt never reaches eBay to produce a counterbalancing
    // success. Requiring a few genuine failures (not just a low score) avoids that deadlock.
    computeSyncConfidenceMock.mockResolvedValue({
      channel: "ebay",
      score: 0,
      windowHours: 24,
      successCount: 0,
      failureCount: 1,
      outOfOrderEventCount: 0,
      totalEventCount: 0,
    });
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalled();
  });

  it("publishes normally once confidence is back above the threshold", async () => {
    computeSyncConfidenceMock.mockResolvedValue({
      channel: "ebay",
      score: 41,
      windowHours: 24,
      successCount: 9,
      failureCount: 1,
      outOfOrderEventCount: 0,
      totalEventCount: 0,
    });
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledTimes(1);
  });

  it("blocks publish and enqueues regeneration when the draft's content hash is stale", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const staleDraft = { ...draft, sourceContentHash: "hash-0" };
    const adapter = ebayAdapter();

    await expect(
      publish(createFakeDb([[product], [staleDraft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1"),
    ).rejects.toThrow(/no longer matches the product's current content/);

    expect(adapter.createListing).not.toHaveBeenCalled();
    expect(enqueueMock).toHaveBeenCalledWith(
      "ai-generate-url",
      { type: "ai_generate", tenantId: TENANT_ID, productId: "p1", reviewFirst: true, retry: "stale:draft-1" },
      `${TENANT_ID}:ai-generate:p1:hash-1`,
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "ai_draft_stale_regeneration_triggered", entityId: "p1" }),
    );
  });

  it("blocks publish and records an audit log when inventory activity looks anomalous", async () => {
    detectInventoryAnomalyMock.mockResolvedValue({
      productId: "p1",
      anomalous: true,
      reasons: ["6 sale events for this product in the last 60min (threshold 5)"],
      windowMinutes: 60,
      saleEventCount: 6,
      maxSingleSaleQuantity: 1,
    });
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await expect(
      publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1"),
    ).rejects.toThrow(/unusual activity detected/);

    expect(adapter.createListing).not.toHaveBeenCalled();
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "anomaly_detected_sync_paused", entityId: "p1" }),
    );
  });

  it("records the just-published price as the new lastSyncedPriceJpy baseline", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();
    const db = createFakeDb([[product], [draft], [listing], [inventory]]);

    await publish(db, TENANT_ID, adapter, "token", "p1");

    expect(db.setMock).toHaveBeenCalledWith(expect.objectContaining({ lastSyncedPriceJpy: product.priceJpy }));
  });

  it("blocks publish when the product has no images, regardless of what every upstream gate decided", async () => {
    // Item #3 of the third hardening round ("多段階フェイルセーフ", stage 3). Deliberately
    // exercised with every upstream gate passing, to prove this check is independent of them.
    const noImageProduct = { ...product, images: [] };
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await expect(
      publish(createFakeDb([[noImageProduct], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1"),
    ).rejects.toThrow(/Refusing to publish product p1 to eBay: no images/);

    expect(adapter.createListing).not.toHaveBeenCalled();
  });

  it("falls back to a real, fee/margin/FX-aware price when the AI draft has no suggested price of its own", async () => {
    // Item #4 of the third hardening round ("価格の動的整合"). costUsd = 10000*0.0067 = 67;
    // with the platform defaults (0 shipping, 30% margin, 15% eBay fee, $0.40/order):
    // P = (67*1.3 + 0 + 0.40) / 0.85 ≈ 87.5/0.85 ≈ 102.94
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(fetchFxRateMock).toHaveBeenCalledTimes(1);
    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ priceUsd: 102.94 }));
  });

  it("uses this product's own shipping/margin overrides instead of the platform defaults when set", async () => {
    const customProduct = { ...product, shippingCostUsdCents: 1500, targetMarginBasisPoints: 5000 }; // $15 shipping, 50% margin
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[customProduct], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    // costUsd = 67; P = (67*1.5 + 15 + 0.40) / 0.85 ≈ 115.9/0.85 ≈ 136.35
    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ priceUsd: 136.35 }));
  });

  it("falls back to the static FX rate without blocking the sync when the real FX API call fails", async () => {
    fetchFxRateMock.mockRejectedValue(new Error("network error"));
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const adapter = ebayAdapter();

    await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1");

    expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ priceUsd: 102.94 }));
  });

  describe("photos", () => {
    const photos = ["https://img.example/a.jpg", "https://img.example/b.jpg", "https://img.example/c.jpg"];
    const sized = (sizes: Record<string, [number, number]>) => async (url: string) => {
      const s = sizes[url];
      return s ? { width: s[0], height: s[1] } : null;
    };
    beforeEach(() => {
      measureImageSizeMock.mockReset().mockResolvedValue({ width: 1280, height: 1280 });
      hasSubrequestBudgetMock.mockReset().mockReturnValue(true);
    });

    it("sends every BASE photo that is at least 500px, leaving off a smaller one, and saves the sizes", async () => {
      measureImageSizeMock.mockImplementation(sized({ [photos[0]!]: [1280, 960], [photos[1]!]: [480, 360], [photos[2]!]: [800, 800] }));
      const db = createFakeDb([[{ ...product, images: photos }], [draft], [listing], [{ quantity: 5, safetyStockBuffer: 0 }]]);
      const adapter = ebayAdapter();

      await publish(db, TENANT_ID, adapter, "token", "p1");

      expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ images: [photos[0], photos[2]] }));
      expect(measureImageSizeMock).toHaveBeenCalledTimes(3);
      expect(db.setMock).toHaveBeenCalledWith({
        imageSizes: { [photos[0]!]: [1280, 960], [photos[1]!]: [480, 360], [photos[2]!]: [800, 800] },
      });
    });

    it("does not publish, before any eBay call, when every photo is too small", async () => {
      measureImageSizeMock.mockResolvedValue({ width: 400, height: 300 });
      const adapter = ebayAdapter();

      const err = await publish(
        createFakeDb([[{ ...product, images: photos }], [draft], [listing], [{ quantity: 5, safetyStockBuffer: 0 }]]),
        TENANT_ID,
        adapter,
        "token",
        "p1",
      ).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(NoUsableImagesError);
      expect((err as Error).message).toContain("写真3枚がすべて小さすぎます");
      expect(adapter.createListing).not.toHaveBeenCalled();
      expect(adapter.getApplicationAccessToken).not.toHaveBeenCalled();
      expect(tryReserveMonthlyEbaySyncMock).not.toHaveBeenCalled();
    });

    it("sends a photo it could not read, leaving the call to eBay", async () => {
      measureImageSizeMock.mockResolvedValue(null);
      const adapter = ebayAdapter();
      await publish(
        createFakeDb([[{ ...product, images: photos }], [draft], [listing], [{ quantity: 5, safetyStockBuffer: 0 }]]),
        TENANT_ID,
        adapter,
        "token",
        "p1",
      );
      expect(adapter.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ images: photos }));
    });
  });
});

describe("update", () => {
  beforeEach(() => {
    recordAuditLogMock.mockClear();
    enqueueMock.mockClear();
    computeDynamicSafetyStockMock.mockClear();
    computeDynamicSafetyStockMock.mockResolvedValue({
      productId: "p1",
      channel: "ebay",
      recommendedBuffer: 0,
      salesPerDay: 0,
      windowDays: 7,
      pollIntervalMinutes: 1,
      confidenceScore: 100,
      riskMultiplier: 1,
    });
    detectInventoryAnomalyMock.mockClear();
    detectInventoryAnomalyMock.mockResolvedValue({
      productId: "p1",
      anomalous: false,
      reasons: [],
      windowMinutes: 60,
      saleEventCount: 0,
      maxSingleSaleQuantity: 0,
    });
    predictStockoutRiskMock.mockClear();
    predictStockoutRiskMock.mockResolvedValue({
      productId: "p1",
      daysUntilStockout: null,
      highRisk: false,
      salesPerDay: 0,
      currentQuantity: 5,
      windowDays: 7,
    });
    isChannelIsolatedMock.mockClear();
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    fetchFxRateMock.mockClear();
    fetchFxRateMock.mockResolvedValue({ fxRateUsdPerJpy: 0.0067, source: "test", fetchedAt: new Date() });
    getTenantBillingStatusMock.mockClear();
    getTenantBillingStatusMock.mockResolvedValue({ plan: "standard" });
    tryReserveMonthlyEbaySyncMock.mockClear();
    tryReserveMonthlyEbaySyncMock.mockResolvedValue(true);
    releaseMonthlyEbaySyncReservationMock.mockClear();
    releaseMonthlyEbaySyncReservationMock.mockResolvedValue(undefined);
  });

  it("still sends price and stock when the category does not take the draft's condition, leaving eBay's as it is", async () => {
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;
    checkConditionMock.mockResolvedValueOnce({ status: "not_allowed", allowed: ["NEW"] });
    await update(createFakeDb([[product], [draft], [listing], [{ quantity: 5 }]]), TENANT_ID, adapter, "token", "p1", "base-1");
    expect(updateListing).toHaveBeenCalledWith("token", "base-1", expect.objectContaining({ quantity: 5, condition: undefined }));
  });

  it("refuses to update once the tenant's plan eBay-sync quota is exhausted, sending only the stock", async () => {
    tryReserveMonthlyEbaySyncMock.mockResolvedValue(false);
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const setInventory = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      setInventory,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await expect(
      update(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1"),
    ).rejects.toThrow(/monthly eBay sync limit/);
    expect(updateListing).not.toHaveBeenCalled();
    expect(setInventory).toHaveBeenCalledWith("token", "base-1", 5);
  });

  it("refunds the reserved eBay-sync quota when the update call to eBay itself fails", async () => {
    const inventory = { quantity: 5, safetyStockBuffer: 0 };
    const updateListing = vi.fn().mockRejectedValue(new Error("eBay rejected it"));
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await expect(
      update(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1"),
    ).rejects.toThrow("eBay rejected it");
    expect(releaseMonthlyEbaySyncReservationMock).toHaveBeenCalledWith(expect.anything(), TENANT_ID);
  });

  it("blocks update when eBay is isolated, without calling updateListing", async () => {
    isChannelIsolatedMock.mockResolvedValue({
      channel: "ebay",
      isolated: true,
      reasons: ["a 429 (rate limited) response was recorded for ebay's own API in the last 15min"],
      windowMinutes: 15,
    });
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await expect(update({} as never, TENANT_ID, adapter, "token", "p1", "base-1")).rejects.toThrow(/eBay is currently isolated/);

    expect(updateListing).not.toHaveBeenCalled();
  });

  it("re-syncs the quantity, buffered by the freshly-computed dynamic safety stock", async () => {
    computeDynamicSafetyStockMock.mockResolvedValue({
      productId: "p1",
      channel: "ebay",
      recommendedBuffer: 3,
      salesPerDay: 1,
      windowDays: 7,
      pollIntervalMinutes: 1,
      confidenceScore: 100,
      riskMultiplier: 1,
    });
    const inventory = { quantity: 8, safetyStockBuffer: 999 }; // stale stored value must be ignored
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await update(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1");

    expect(updateListing).toHaveBeenCalledWith(
      "token",
      "base-1",
      expect.objectContaining({ quantity: 5, condition: "USED_GOOD" }),
    );
  });

  it("restores status to 'published' on a successful update, recovering a listing stuck at 'error' from an earlier failed attempt", async () => {
    // Regression: a prior failed update sets channel_listings.status to "error" (see the SQS
    // handler's catch block). Before this fix, a *successful* update only ever cleared
    // lastError, never restored status -- so a transient failure followed by a successful
    // retry left the listing permanently reading "error" even though it was fully in sync,
    // and product-fetch/inventory-sync-worker both gate further automatic sync on
    // status === "published", silently stopping all future syncing for it.
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;
    const db = createFakeDb([[product], [draft], [listing], [inventory]]);

    await update(db, TENANT_ID, adapter, "token", "p1", "base-1");

    expect(db.setMock).toHaveBeenCalledWith(expect.objectContaining({ status: "published", lastError: null }));
  });

  it("withholds one extra unit on top of the dynamic buffer for a product predicted to sell out soon", async () => {
    predictStockoutRiskMock.mockResolvedValue({
      productId: "p1",
      daysUntilStockout: 0.5,
      highRisk: true,
      salesPerDay: 4,
      currentQuantity: 2,
      windowDays: 7,
    });
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await update(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1");

    // recommendedBuffer 0 (default mock) + 1 preemptive unit = quantity 7, not 8
    expect(updateListing).toHaveBeenCalledWith("token", "base-1", expect.objectContaining({ quantity: 7 }));
  });

  it("sends the draft's own description when the templates table is not there yet (code before migration)", async () => {
    listListingTemplatesMock.mockRejectedValueOnce(Object.assign(new Error("Failed query"), { cause: { code: "42P01" } }));
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;
    await update(createFakeDb([[product], [draft], [listing], [{ quantity: 1, safetyStockBuffer: 0 }]]), TENANT_ID, adapter, "token", "p1", "base-1");
    expect(updateListing).toHaveBeenCalledWith("token", "base-1", expect.objectContaining({ descriptionHtmlEn: "<p>d</p>" }));
    expect(isMissingTable(new Error("connection reset"))).toBe(false);
  });

  it("sends the shop's general English template on update, so a changed template reaches a live listing", async () => {
    listListingTemplatesMock.mockResolvedValueOnce([{ ebayCategoryId: "", body: "Thank you!" }]);
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;
    await update(createFakeDb([[product], [draft], [listing], [{ quantity: 1, safetyStockBuffer: 0 }]]), TENANT_ID, adapter, "token", "p1", "base-1");
    expect(updateListing).toHaveBeenCalledWith(
      "token",
      "base-1",
      expect.objectContaining({ descriptionHtmlEn: "<p>d</p><!-- shop-template --><hr><p>Thank you!</p><!-- /shop-template -->" }),
    );
  });

  it("always resends item specifics, so a required aspect wiped by an earlier failed PUT gets restored", async () => {
    const inventory = { quantity: 8, safetyStockBuffer: 3 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;
    const draftWithSpecifics = { ...draft, itemSpecifics: { Type: "Bracelet", Brand: "Unbranded" } };

    await update(createFakeDb([[product], [draftWithSpecifics], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1");

    expect(updateListing).toHaveBeenCalledWith(
      "token",
      "base-1",
      expect.objectContaining({ itemSpecifics: { Type: "Bracelet", Brand: "Unbranded" } }),
    );
  });

  it("leaves quantity undefined when there is no inventory_master row yet", async () => {
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await update(createFakeDb([[product], [draft], [listing], []]), TENANT_ID, adapter, "token", "p1", "base-1");

    expect(updateListing).toHaveBeenCalledWith("token", "base-1", expect.objectContaining({ quantity: undefined }));
  });

  describe("when the rest of an update cannot go, the stock still does", () => {
    const refused = (status: number) => new EbayApiError(status, JSON.stringify({ errors: [{ errorId: 25002, message: "The title is too long." }] }));
    const withUpdate = (updateListing: () => Promise<void>) => {
      const setInventory = vi.fn().mockResolvedValue(undefined);
      const adapter = {
        updateListing,
        setInventory,
        getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
        getRequiredItemAspects: vi.fn().mockResolvedValue([]),
      } as unknown as EbayAdapter;
      return { adapter, setInventory };
    };
    const rows = (quantity: number, over: object = {}) => createFakeDb([[product], [draft], [{ ...listing, ...over }], [{ quantity, safetyStockBuffer: 0 }]]);

    it("sends the stock alone after eBay refuses the content, also when the update was rolled back", async () => {
      for (const err of [refused(400), new EbayPartialUpdateRolledBackError(refused(400))]) {
        const { adapter, setInventory } = withUpdate(vi.fn().mockRejectedValue(err));
        await expect(update(rows(3), TENANT_ID, adapter, "token", "p1", "base-1")).rejects.toBe(err);
        expect(setInventory.mock.calls).toEqual([["token", "base-1", 3]]);
      }
    });

    it("keeps eBay's refusal as the outcome when the stock is refused too", async () => {
      const err = refused(400);
      const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { adapter, setInventory } = withUpdate(vi.fn().mockRejectedValue(err));
      setInventory.mockRejectedValue(refused(400));
      await expect(update(rows(3), TENANT_ID, adapter, "token", "p1", "base-1")).rejects.toBe(err);
      warned.mockRestore();
    });

    it("leaves it to the retry when eBay is down, limiting calls, or the login expired", async () => {
      for (const status of [401, 403, 429, 500]) {
        const { adapter, setInventory } = withUpdate(vi.fn().mockRejectedValue(refused(status)));
        await expect(update(rows(3), TENANT_ID, adapter, "token", "p1", "base-1")).rejects.toThrow();
        expect(setInventory).not.toHaveBeenCalled();
      }
    });

    it("sends the stock while the English text is being rewritten, and 0 for a paused listing", async () => {
      for (const [over, sent] of [[{}, 3], [{ pausedReason: "loss" }, 0]] as const) {
        const { adapter, setInventory } = withUpdate(vi.fn());
        const db = createFakeDb([[product], [{ ...draft, sourceContentHash: "hash-0" }], [{ ...listing, ...over }], [{ quantity: 3, safetyStockBuffer: 0 }]]);
        await expect(update(db, TENANT_ID, adapter, "token", "p1", "base-1")).rejects.toThrow(/no longer matches/);
        expect(setInventory.mock.calls).toEqual([["token", "base-1", sent]]);
      }
    });
  });

  it("blocks update and enqueues regeneration when the draft's content hash is stale", async () => {
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const staleDraft = { ...draft, sourceContentHash: "hash-0" };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await expect(
      update(createFakeDb([[product], [staleDraft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1"),
    ).rejects.toThrow(/no longer matches the product's current content/);

    expect(updateListing).not.toHaveBeenCalled();
    expect(enqueueMock).toHaveBeenCalledWith(
      "ai-generate-url",
      { type: "ai_generate", tenantId: TENANT_ID, productId: "p1", reviewFirst: true, retry: "stale:draft-1" },
      `${TENANT_ID}:ai-generate:p1:hash-1`,
    );
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "ai_draft_stale_regeneration_triggered", entityId: "p1" }),
    );
  });

  it("blocks update and records an audit log when inventory activity looks anomalous", async () => {
    detectInventoryAnomalyMock.mockResolvedValue({
      productId: "p1",
      anomalous: true,
      reasons: ["a single sale event moved 15 units (threshold 10)"],
      windowMinutes: 60,
      saleEventCount: 1,
      maxSingleSaleQuantity: 15,
    });
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await expect(
      update(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1"),
    ).rejects.toThrow(/unusual activity detected/);

    expect(updateListing).not.toHaveBeenCalled();
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "anomaly_detected_sync_paused", entityId: "p1" }),
    );
  });

  it("records the just-updated price as the new lastSyncedPriceJpy baseline", async () => {
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;
    const db = createFakeDb([[product], [draft], [listing], [inventory]]);

    await update(db, TENANT_ID, adapter, "token", "p1", "base-1");

    expect(db.setMock).toHaveBeenCalledWith(expect.objectContaining({ lastSyncedPriceJpy: product.priceJpy }));
  });

  it("records a distinct 価格変更 lifecycle event when the price actually changed since the last sync", async () => {
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const priceChangedListing = { lastSyncedPriceJpy: product.priceJpy + 1000 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await update(createFakeDb([[product], [draft], [priceChangedListing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1");

    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "product_price_changed",
        entityId: "p1",
        before: { priceJpy: product.priceJpy + 1000 },
        after: { priceJpy: product.priceJpy },
      }),
    );
  });

  it("does not record a 価格変更 event when the price is unchanged", async () => {
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const samePriceListing = { lastSyncedPriceJpy: product.priceJpy };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await update(createFakeDb([[product], [draft], [samePriceListing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1");

    expect(recordAuditLogMock).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "product_price_changed" }),
    );
  });

  it("records an audit log when the adapter reports it auto-rolled-back a partial update, and still propagates the failure", async () => {
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const rollbackError = new EbayPartialUpdateRolledBackError(new Error("offer PUT failed"));
    const updateListing = vi.fn().mockRejectedValue(rollbackError);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await expect(
      update(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1"),
    ).rejects.toBe(rollbackError);

    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "auto_rollback_applied", entityId: "p1" }),
    );
  });

  it("blocks update when the draft's condition is empty, regardless of what every upstream gate decided", async () => {
    // Item #3 of the third hardening round ("多段階フェイルセーフ", stage 3).
    const emptyConditionDraft = { ...draft, condition: "" };
    const inventory = { quantity: 8, safetyStockBuffer: 0 };
    const updateListing = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      updateListing,
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter;

    await expect(
      update(createFakeDb([[product], [emptyConditionDraft], [listing], [inventory]]), TENANT_ID, adapter, "token", "p1", "base-1"),
    ).rejects.toThrow(/Refusing to update product p1 on eBay: condition is empty/);

    expect(updateListing).not.toHaveBeenCalled();
  });

  describe("photos", () => {
    const photos = ["https://img.example/a.jpg", "https://img.example/b.jpg"];
    function adapterFor(updateListing = vi.fn().mockResolvedValue(undefined)) {
      return {
        updateListing,
        getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
        getRequiredItemAspects: vi.fn().mockResolvedValue([]),
      } as unknown as EbayAdapter;
    }
    beforeEach(() => {
      measureImageSizeMock.mockReset().mockResolvedValue({ width: 1280, height: 1280 });
      hasSubrequestBudgetMock.mockReset().mockReturnValue(true);
    });

    it("uses the saved sizes on a stock or price update: no photo is fetched again", async () => {
      const withSizes = { ...product, images: photos, imageSizes: { [photos[0]!]: [1280, 1280], [photos[1]!]: [300, 300] } };
      const updateListing = vi.fn().mockResolvedValue(undefined);
      const db = createFakeDb([[withSizes], [draft], [listing], [{ quantity: 5, safetyStockBuffer: 0 }]]);

      await update(db, TENANT_ID, adapterFor(updateListing), "token", "p1", "base-1");

      expect(measureImageSizeMock).not.toHaveBeenCalled();
      expect(db.setMock).not.toHaveBeenCalledWith(expect.objectContaining({ imageSizes: expect.anything() }));
      expect(updateListing).toHaveBeenCalledWith("token", "base-1", expect.objectContaining({ images: [photos[0]] }));
    });

    it("measures only a photo added in BASE since the last sync", async () => {
      const withSizes = { ...product, images: photos, imageSizes: { [photos[0]!]: [1280, 1280] } };
      await update(
        createFakeDb([[withSizes], [draft], [listing], [{ quantity: 5, safetyStockBuffer: 0 }]]),
        TENANT_ID,
        adapterFor(),
        "token",
        "p1",
        "base-1",
      );
      expect(measureImageSizeMock).toHaveBeenCalledTimes(1);
      expect(measureImageSizeMock).toHaveBeenCalledWith(photos[1]);
    });

    it("keeps the live listing's photos when every BASE photo is too small", async () => {
      measureImageSizeMock.mockResolvedValue({ width: 320, height: 240 });
      const updateListing = vi.fn().mockResolvedValue(undefined);
      await update(
        createFakeDb([[{ ...product, images: photos }], [draft], [listing], [{ quantity: 5, safetyStockBuffer: 0 }]]),
        TENANT_ID,
        adapterFor(updateListing),
        "token",
        "p1",
        "base-1",
      );
      expect(updateListing).toHaveBeenCalledWith("token", "base-1", expect.objectContaining({ images: undefined }));
    });
  });
});

describe("a price without profit settings", () => {
  // BASE 10,000 yen at 0.0067: $67.00.
  const priceOf = async (own: Partial<typeof product> = {}) => {
    const createListing = vi.fn().mockResolvedValue({ externalId: "base-1" });
    const adapter = { createListing, getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"), getRequiredItemAspects: vi.fn().mockResolvedValue([]) } as unknown as EbayAdapter;
    fetchFxRateMock.mockResolvedValue({ fxRateUsdPerJpy: 0.0067, source: "test", fetchedAt: new Date() });
    await publish(createFakeDb([[{ ...product, ...own }], [draft], [listing], [{ quantity: 5 }]]), TENANT_ID, adapter, "token", "p1");
    return (createListing.mock.calls[0]![1] as { priceUsd: number }).priceUsd;
  };
  const formula = (shippingUsd: number, targetMarginRatio: number) => core.computeDynamicPrice({ costJpy: 10000, fxRateUsdPerJpy: 0.0067, shippingUsd, targetMarginRatio }).recommendedPriceUsd;

  it("counts the shipping and the rate the shop saved, unless the product has its own", async () => {
    expect(await priceOf()).toBe(formula(0, core.DEFAULT_TARGET_MARGIN_RATIO));
    getPricingDefaultsMock.mockResolvedValue({ intlShippingJpy: 3000, markupBps: 5000 });
    expect(await priceOf()).toBeCloseTo(formula(20.1, 0.5), 2);
    expect(await priceOf({ shippingCostUsdCents: 0, targetMarginBasisPoints: 0 } as never)).toBe(formula(0, 0));
    // 0 is a value, not "not set".
    getPricingDefaultsMock.mockResolvedValue({ intlShippingJpy: 0, markupBps: 0 });
    expect(await priceOf()).toBe(formula(0, 0));
    getPricingDefaultsMock.mockResolvedValue({ intlShippingJpy: null, markupBps: null });
  });
});

describe("V15 profit guard in publish/update", () => {
  const policy = core.ProfitPolicy.parse({
    ebayFees: [{ label: "fee", rateBps: 1325, fixedUsdCents: 40 }],
    payoutFxSpreadBps: 200,
    costBasis: "product_cost",
    baseFeeRateBps: 0,
    baseFeeFixedJpy: 0,
    minimumProfitJpy: 1000,
    targetMarkupBps: 3000,
    repricing: core.DEFAULT_REPRICING_POLICY,
    confirmedAt: "2026-12-14T00:00:00.000Z",
  });
  const fx = { usdPerJpy: 1 / 150, rateDate: new Date().toISOString().slice(0, 10), fetchedAt: new Date() };
  const guardProduct = { priceJpy: 10000, costJpy: 5000, intlShipping: { jpy: 2000 }, domesticShippingJpy: null };
  const bands = () => {
    const b = core.computePriceBands(policy, guardProduct, fx);
    if (!b.ok) throw new Error("bands");
    return b.bands;
  };
  const inventory = { quantity: 5, safetyStockBuffer: 0, version: 1 };

  beforeEach(() => {
    computeSyncConfidenceMock.mockResolvedValue({ channel: "ebay", score: 100, windowHours: 24, successCount: 0, failureCount: 0, outOfOrderEventCount: 0, totalEventCount: 0 });
    computeDynamicSafetyStockMock.mockResolvedValue({ productId: "p1", channel: "ebay", recommendedBuffer: 0, salesPerDay: 0, windowDays: 7, pollIntervalMinutes: 1, confidenceScore: 100, riskMultiplier: 1 });
    detectInventoryAnomalyMock.mockResolvedValue({ productId: "p1", anomalous: false, reasons: [], windowMinutes: 60, saleEventCount: 0, maxSingleSaleQuantity: 0 });
    predictStockoutRiskMock.mockResolvedValue({ productId: "p1", daysUntilStockout: null, highRisk: false, salesPerDay: 0, currentQuantity: 5, windowDays: 7 });
    isChannelIsolatedMock.mockResolvedValue({ channel: "ebay", isolated: false, reasons: [], windowMinutes: 15 });
    getTenantBillingStatusMock.mockResolvedValue({ plan: "standard" });
    tryReserveMonthlyEbaySyncMock.mockResolvedValue(true);
    getProfitPolicyMock.mockResolvedValue(policy);
    getFxQuoteMock.mockResolvedValue(fx);
    loadGuardProductMock.mockResolvedValue(guardProduct);
    fetchFxRateMock.mockClear();
    recordAuditLogMock.mockClear();
    recordSyncErrorMock.mockClear();
  });
  afterEach(() => {
    getProfitPolicyMock.mockResolvedValue(null);
    getFxQuoteMock.mockResolvedValue(null);
  });

  function adapter() {
    return {
      createListing: vi.fn().mockResolvedValue({ externalId: "base-1" }),
      updateListing: vi.fn().mockResolvedValue(undefined),
      getApplicationAccessToken: vi.fn().mockResolvedValue("app-token"),
      getRequiredItemAspects: vi.fn().mockResolvedValue([]),
    } as unknown as EbayAdapter & { createListing: ReturnType<typeof vi.fn>; updateListing: ReturnType<typeof vi.fn> };
  }

  it("publishes at the formula's target price and ignores an AI-suggested price", async () => {
    const a = adapter();
    const db = createFakeDb([[product], [{ ...draft, suggestedPriceUsd: 999 }], [listing], [inventory]]);
    await publish(db, TENANT_ID, a, "token", "p1");
    expect(a.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ priceUsd: bands().targetUsdCents / 100 }));
    expect(fetchFxRateMock).not.toHaveBeenCalled(); // no per-listing FX fetch and no static fallback rate
    expect(db.setMock).toHaveBeenCalledWith(expect.objectContaining({ lastSyncedPriceUsdCents: bands().targetUsdCents, publishedAt: expect.any(Date) }));
  });

  it("raises a merchant-set price that would lose money to the profit floor", async () => {
    const a = adapter();
    const db = createFakeDb([[product], [{ ...draft, suggestedPriceUsd: 100, priceSetBy: "merchant", sourcePriceJpy: 10000 }], [listing], [inventory]]);
    await publish(db, TENANT_ID, a, "token", "p1");
    expect(a.createListing).toHaveBeenCalledWith("token", expect.objectContaining({ priceUsd: bands().floorUsdCents / 100 }));
    expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "price_raised_to_profit_floor" }));
  });

  it("holds a publish when the cost or the FX rate is unknown -- no guessed price reaches eBay", async () => {
    loadGuardProductMock.mockResolvedValue({ ...guardProduct, costJpy: null });
    getFxQuoteMock.mockResolvedValue(null);
    const a = adapter();
    const err = await publish(createFakeDb([[product], [draft], [listing], [inventory]]), TENANT_ID, a, "token", "p1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PriceGuardHoldError);
    expect((err as InstanceType<typeof PriceGuardHoldError>).reasons).toEqual(["fx_unavailable", "cost_unknown"]);
    expect(a.createListing).not.toHaveBeenCalled();
  });

  it("an update keeps eBay's price when the guard cannot decide, but still syncs stock", async () => {
    getFxQuoteMock.mockResolvedValue(null);
    const a = adapter();
    const live = { lastSyncedPriceJpy: 10000, lastSyncedPriceUsdCents: 9000, repricedUsdCents: null, pausedReason: null };
    await update(createFakeDb([[product], [draft], [live], [inventory]]), TENANT_ID, a, "token", "p1", "base-1");
    const payload = a.updateListing.mock.calls[0]![2] as { priceUsd?: number; quantity?: number };
    expect(payload.priceUsd).toBeUndefined();
    expect(payload.quantity).toBe(5);
    expect(recordSyncErrorMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ errorCode: "price_guard_hold" }));
  });

  it("an update lifts a live price that fell below the floor, and keeps one above it", async () => {
    const a = adapter();
    const low = { lastSyncedPriceJpy: 10000, lastSyncedPriceUsdCents: 100, repricedUsdCents: null, pausedReason: null };
    await update(createFakeDb([[product], [draft], [low], [inventory]]), TENANT_ID, a, "token", "p1", "base-1");
    expect((a.updateListing.mock.calls[0]![2] as { priceUsd: number }).priceUsd).toBe(bands().floorUsdCents / 100);

    const b = adapter();
    const high = { ...low, lastSyncedPriceUsdCents: bands().targetUsdCents + 500 };
    await update(createFakeDb([[product], [draft], [high], [inventory]]), TENANT_ID, b, "token", "p1", "base-1");
    expect((b.updateListing.mock.calls[0]![2] as { priceUsd: number }).priceUsd).toBe((bands().targetUsdCents + 500) / 100);
  });

  it("an update sends an automatic reprice made for the current BASE price, and 0 stock while paused for a loss", async () => {
    const a = adapter();
    const repriced = {
      lastSyncedPriceJpy: 10000,
      lastSyncedPriceUsdCents: 9000,
      repricedUsdCents: bands().targetUsdCents + 100,
      repricedForPriceJpy: 10000,
      pausedReason: "loss_risk",
    };
    await update(createFakeDb([[product], [draft], [repriced], [inventory]]), TENANT_ID, a, "token", "p1", "base-1");
    expect(a.updateListing.mock.calls[0]![2]).toMatchObject({ priceUsd: (bands().targetUsdCents + 100) / 100, quantity: 0 });
  });

  it("a held publish waits for the merchant instead of failing and retrying", async () => {
    loadGuardProductMock.mockResolvedValue({ ...guardProduct, intlShipping: null });
    claimJobsMock.mockResolvedValueOnce([{ id: "job-1", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1" }, attempts: 0 }]);
    const db = createFakeDb([[product], [{ productId: "p1", channel: "ebay", externalId: null, status: "pending_approval" }], [product], [draft], [listing], [inventory]]);
    handlerFakeDb = db;
    resolveProductSyncErrorsMock.mockClear();
    completeJobMock.mockClear();
    failJobMock.mockClear();
    const result = await handler();
    expect(result).toEqual({ processed: 1, failed: 0 });
    expect(completeJobMock).toHaveBeenCalledWith(expect.anything(), "job-1");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(db.setMock).toHaveBeenCalledWith(expect.objectContaining({ status: "pending_approval", lastError: expect.stringContaining("海外送料が未入力です") }));
    // Held, not sent: nothing about the product's earlier eBay errors is settled.
    expect(resolveProductSyncErrorsMock).not.toHaveBeenCalled();
  });

  it("a successful send closes only the failures it proves over (an update keeps a price hold open)", () => {
    expect(RESOLVED_BY_PUBLISH).toEqual(expect.arrayContaining(["ebay_images_too_small", "ebay_publish_failed", "price_guard_hold"]));
    expect(RESOLVED_BY_UPDATE).toContain("ebay_images_too_small");
    expect(RESOLVED_BY_UPDATE).not.toContain("price_guard_hold");
    expect(RESOLVED_BY_PUBLISH).not.toContain("ebay_tracking_sync_failed");
  });
});

describe("resolveEbayImages", () => {
  beforeEach(() => {
    hasSubrequestBudgetMock.mockReset().mockReturnValue(true);
  });

  it("defers, without fetching, when the invocation lacks the fetch budget to measure", async () => {
    hasSubrequestBudgetMock.mockReturnValue(false);
    const measure = vi.fn();
    const err = await resolveEbayImages(
      createFakeDb([]),
      { id: "p1", tenantId: TENANT_ID, images: ["u1", "u2"], imageSizes: null },
      measure,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImageMeasureDeferredError);
    expect(hasSubrequestBudgetMock).toHaveBeenCalledWith(2 + 13);
    expect(measure).not.toHaveBeenCalled();
  });

  it("saves sizes for the current photos only, dropping photos removed in BASE", async () => {
    const db = createFakeDb([]);
    await resolveEbayImages(
      db,
      { id: "p1", tenantId: TENANT_ID, images: ["kept", "new"], imageSizes: { kept: [900, 900], removed: [800, 800] } },
      async () => ({ width: 640, height: 480 }),
    );
    expect(db.setMock).toHaveBeenCalledWith({ imageSizes: { kept: [900, 900], new: [640, 480] } });
  });
});

describe("processTrackingUploadRetry", () => {
  const order = {
    id: "o1",
    externalOrderId: "ext-order-1",
    ebayLineItemId: "li-1",
    quantity: 2,
    trackingNumber: "1234567890",
    shippingCarrierCode: "Japan Post",
    ebayTrackingSyncedAt: null,
  };
  const message = { type: "ebay_tracking_upload" as const, tenantId: TENANT_ID, productId: "p1", orderId: "o1" };
  const idempotencyKey = `${TENANT_ID}:ebay-tracking-upload:o1`;

  function fakeAdapter(overrides: Partial<Record<string, unknown>> = {}) {
    return { createShippingFulfillment: vi.fn().mockResolvedValue(undefined), hasShippingFulfillment: vi.fn().mockResolvedValue(false), ...overrides } as unknown as EbayAdapter;
  }

  beforeEach(() => {
    getOrderByIdMock.mockReset();
    getSyncJobByIdempotencyKeyMock.mockReset().mockResolvedValue(undefined);
    markEbayTrackingSyncedMock.mockClear();
    markSyncJobCompletedMock.mockClear();
    markSyncJobFailedMock.mockClear();
    listConnectedAccountIdsMock.mockClear().mockResolvedValue(["acct-1"]);
    getValidAccessTokenMock.mockClear().mockResolvedValue("token");
    recordSyncErrorMock.mockClear();
    resolveTrackingErrorsMock.mockClear();
  });

  it("succeeds and marks both the order and its outbox job as synced", async () => {
    getOrderByIdMock.mockResolvedValue(order);
    getSyncJobByIdempotencyKeyMock.mockResolvedValue({ id: "job-1", attempts: 0 });
    const createShippingFulfillment = vi.fn().mockResolvedValue(undefined);
    const adapter = fakeAdapter({ createShippingFulfillment });

    const result = await processTrackingUploadRetry({} as never, adapter, message, "msg-1");

    expect(result).toEqual({ retryable: false });
    expect(createShippingFulfillment).toHaveBeenCalledWith("token", "ext-order-1", "li-1", 2, "1234567890", "Japan Post");
    expect(markEbayTrackingSyncedMock).toHaveBeenCalledWith({}, TENANT_ID, "o1");
    expect(markSyncJobCompletedMock).toHaveBeenCalledWith({}, "job-1");
    expect(getSyncJobByIdempotencyKeyMock).toHaveBeenCalledWith({}, TENANT_ID, idempotencyKey);
  });

  it("never re-registers a shipment that's already synced -- not even a second eBay call", async () => {
    getOrderByIdMock.mockResolvedValue({ ...order, ebayTrackingSyncedAt: new Date() });
    getSyncJobByIdempotencyKeyMock.mockResolvedValue({ id: "job-1", attempts: 0 });
    const createShippingFulfillment = vi.fn();
    const adapter = fakeAdapter({ createShippingFulfillment });

    const result = await processTrackingUploadRetry({} as never, adapter, message, "msg-1");

    expect(result).toEqual({ retryable: false });
    expect(createShippingFulfillment).not.toHaveBeenCalled();
    expect(markSyncJobCompletedMock).toHaveBeenCalledWith({}, "job-1");
  });

  it("does not register the parcel again when the lost attempt had reached eBay, and clears its error", async () => {
    getOrderByIdMock.mockResolvedValue(order);
    getSyncJobByIdempotencyKeyMock.mockResolvedValue({ id: "job-1", attempts: 1 });
    const hasShippingFulfillment = vi.fn().mockResolvedValue(true);
    const adapter = fakeAdapter({ hasShippingFulfillment });

    expect(await processTrackingUploadRetry({} as never, adapter, message, "msg-1")).toEqual({ retryable: false });
    expect(hasShippingFulfillment).toHaveBeenCalledWith("token", "ext-order-1", "li-1", "1234567890");
    expect(adapter.createShippingFulfillment).not.toHaveBeenCalled();
    expect(markEbayTrackingSyncedMock).toHaveBeenCalledWith({}, TENANT_ID, "o1");
    expect(resolveTrackingErrorsMock).toHaveBeenCalledWith({}, TENANT_ID, "job-1");
  });

  it("does not send a refused number again, but tries again when eBay is down", async () => {
    getOrderByIdMock.mockResolvedValue(order);
    getSyncJobByIdempotencyKeyMock.mockResolvedValue({ id: "job-1", attempts: 1 });
    const run = (status: number) =>
      processTrackingUploadRetry({} as never, fakeAdapter({ createShippingFulfillment: vi.fn().mockRejectedValue(new EbayApiError(status, "x")) }), message, "msg-1");
    expect(await run(400)).toEqual({ retryable: false });
    expect(await run(503)).toEqual({ retryable: true });
    expect(recordSyncErrorMock).toHaveBeenCalledTimes(2);
    expect(resolveTrackingErrorsMock).not.toHaveBeenCalled();
  });

  it("records a retryable failure with the job's id when the eBay call itself fails", async () => {
    getOrderByIdMock.mockResolvedValue(order);
    getSyncJobByIdempotencyKeyMock.mockResolvedValue({ id: "job-1", attempts: 1 });
    const adapter = fakeAdapter({ createShippingFulfillment: vi.fn().mockRejectedValue(new Error("eBay rejected the request")) });

    const result = await processTrackingUploadRetry({} as never, adapter, message, "msg-1");

    expect(result).toEqual({ retryable: true });
    expect(markSyncJobFailedMock).toHaveBeenCalledWith({}, "job-1", 1);
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ tenantId: TENANT_ID, jobId: "job-1", channel: "ebay", errorCode: "ebay_tracking_sync_failed" }),
    );
    expect(markSyncJobCompletedMock).not.toHaveBeenCalled();
  });

  it("is non-retryable (and records no jobId) when there's no matching sync_jobs row to update", async () => {
    getOrderByIdMock.mockResolvedValue(order);
    getSyncJobByIdempotencyKeyMock.mockResolvedValue(undefined);
    const adapter = fakeAdapter({ createShippingFulfillment: vi.fn().mockRejectedValue(new Error("boom")) });

    await processTrackingUploadRetry({} as never, adapter, message, "msg-1");

    expect(markSyncJobFailedMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).toHaveBeenCalledWith({}, expect.objectContaining({ jobId: null }));
  });

  it("is non-retryable when the order itself no longer exists", async () => {
    getOrderByIdMock.mockResolvedValue(undefined);
    const adapter = fakeAdapter();

    const result = await processTrackingUploadRetry({} as never, adapter, message, "msg-1");

    expect(result).toEqual({ retryable: true });
    expect(adapter.createShippingFulfillment).not.toHaveBeenCalled();
  });

  it("is non-retryable when the message carries no orderId at all", async () => {
    const result = await processTrackingUploadRetry({} as never, fakeAdapter(), { ...message, orderId: undefined }, "msg-1");
    expect(result).toEqual({ retryable: false });
    expect(getOrderByIdMock).not.toHaveBeenCalled();
  });
});

/**
 * Orchestration-level tests: what claimJobs/completeJob/failJob dispatch looks like now
 * that there's no SQSEvent/batchItemFailures contract to drive it. publish()/update()'s own
 * business logic is exhaustively covered above and untouched by this phase -- these tests
 * only exercise the two realistically-reachable dispatch paths without re-simulating a full
 * publish/update success run: the ebay_tracking_upload branch (which delegates to
 * processTrackingUploadRetry, itself already covered above) and a generic early failure
 * (no eBay account connected) for the ebay_publish/ebay_update branch.
 */
describe("while eBay is not answering", () => {
  it("an approved product waits with the reason shown, and is not a failure", async () => {
    isChannelIsolatedMock.mockResolvedValueOnce({ channel: "ebay", isolated: true, reasons: ["3 server errors"], windowMinutes: 15 });
    recordSyncErrorMock.mockClear();
    failJobMock.mockClear();
    deferJobMock.mockClear();
    settleChangeTargetMock.mockClear();
    claimJobsMock.mockResolvedValueOnce([
      { id: "job-w", type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1", changeId: "c1" }, attempts: 0, maxAttempts: 5 },
    ]);
    handlerFakeDb = createFakeDb([[product], [{ ...listing, externalId: null, status: "pending_approval" }], [{ quantity: 1 }]]);

    expect(await handler()).toEqual({ processed: 0, failed: 0 });
    expect(deferJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-w", expect.any(Date), expect.stringContaining("isolated"));
    expect(handlerFakeDb.setMock.mock.calls).toEqual([[{ lastError: expect.stringContaining("自動で送ります"), updatedAt: expect.any(Date) }]]);
    for (const m of [recordSyncErrorMock, failJobMock, settleChangeTargetMock]) expect(m).not.toHaveBeenCalled();
  });
});

describe("an update of a live listing", () => {
  // As the real store does: what is finished once is never done again under the same key.
  const finished = new Set<string>();
  const store = { tryClaim: async (key: string) => (finished.has(key) ? { key, status: "completed", result: undefined } : null), complete: async (key: string) => void finished.add(key), fail: async () => undefined };
  const updateListing = vi.fn().mockResolvedValue(undefined);
  const live = { externalId: "ext-1", status: "published", lastSyncedPriceJpy: 10000, lastSyncedPriceUsdCents: 9000, repricedAt: null, repricedUsdCents: null, pausedReason: null as string | null };
  const state = { listing: live, draft: { ...draft, suggestedPriceUsd: 10000 as number | null } };
  let n = 0;
  const send = async (id = `job-u${++n}`) => {
    claimJobsMock.mockResolvedValueOnce([{ id, type: "ebay_sync", payload: { type: "ebay_update", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 }]);
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
  };

  beforeEach(async () => {
    const tables = await import("@ai-ec/db");
    const rows = (table: unknown) =>
      table === tables.productMaster ? [product] : table === tables.aiListingDraft ? [state.draft] : table === tables.channelListings ? [state.listing] : table === tables.inventoryMaster ? [{ quantity: 5, version: 1 }] : [];
    handlerFakeDb = { ...createFakeDb([]), select: () => ({ from: (table: unknown) => chain(rows(table)) }) };
    finished.clear();
    updateListing.mockClear();
    listConnectedAccountIdsMock.mockReset().mockResolvedValue(["acct-1"]);
    getIdempotencyStoreMock.mockReturnValue(store as never);
    createEbayAdapterMock.mockReturnValue({ updateListing, getApplicationAccessToken: async () => "app", getRequiredItemAspects: async () => [] } as unknown as EbayAdapter);
    state.listing = live;
  });
  afterEach(() => {
    getIdempotencyStoreMock.mockReset().mockReturnValue({ tryClaim: async () => null, complete: async () => undefined, fail: async () => undefined });
    createEbayAdapterMock.mockReset().mockReturnValue({ createShippingFulfillment: trackingFulfillmentMock, hasShippingFulfillment: async () => false } as unknown as EbayAdapter);
  });

  it("sends each new price the seller chose, one they had before included", async () => {
    for (const cents of [10000, 11000, 10000]) {
      state.draft = { ...draft, suggestedPriceUsd: cents };
      await send();
    }
    expect(updateListing.mock.calls.map((c) => c[2].priceUsd)).toEqual([100, 110, 100]);
  });

  it("puts a listing paused for a loss back on sale, and pauses it again", async () => {
    for (const pausedReason of [null, "loss_risk", null, "loss_risk"]) {
      state.listing = { ...live, pausedReason };
      await send();
    }
    expect(updateListing.mock.calls.map((c) => c[2].quantity)).toEqual([5, 0, 5, 0]);
  });

  it("does not send the same job twice", async () => {
    await send("job-same");
    await send("job-same");
    expect(updateListing).toHaveBeenCalledTimes(1);
  });
});

describe("handler", () => {
  beforeEach(() => {
    handlerFakeDb = createFakeDb([]);
    claimJobsMock.mockReset().mockResolvedValue([]);
    completeJobMock.mockClear();
    failJobMock.mockClear();
    getOrderByIdMock.mockReset();
    getSyncJobByIdempotencyKeyMock.mockReset().mockResolvedValue(undefined);
    markSyncJobCompletedMock.mockClear();
    markSyncJobFailedMock.mockClear();
    listConnectedAccountIdsMock.mockReset().mockResolvedValue(["acct-1"]);
    recordSyncErrorMock.mockClear();
    trackingFulfillmentMock.mockReset().mockResolvedValue(undefined);
  });

  it("completes an ebay_tracking_upload job that succeeds", async () => {
    getOrderByIdMock.mockResolvedValue({
      id: "o1",
      externalOrderId: "ext-1",
      ebayLineItemId: "li-1",
      quantity: 1,
      trackingNumber: "T1",
      shippingCarrierCode: "Japan Post",
      ebayTrackingSyncedAt: null,
    });
    claimJobsMock.mockResolvedValue([
      { id: "job-1", type: "ebay_sync", payload: { type: "ebay_tracking_upload", tenantId: TENANT_ID, orderId: "o1" }, attempts: 0, maxAttempts: 5 },
    ]);

    const result = await handler();

    expect(claimJobsMock).toHaveBeenCalledWith("ebay_sync", 5);
    expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-1");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 1, failed: 0 });
  });

  it("fails an ebay_tracking_upload job that comes back retryable", async () => {
    getOrderByIdMock.mockResolvedValue(undefined); // "order no longer exists" -- processTrackingUploadRetry's own retryable:true case
    claimJobsMock.mockResolvedValue([
      { id: "job-2", type: "ebay_sync", payload: { type: "ebay_tracking_upload", tenantId: TENANT_ID, orderId: "o1" }, attempts: 0, maxAttempts: 5 },
    ]);

    const result = await handler();

    expect(failJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-2", expect.any(String));
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 0, failed: 1 });
  });

  it("fails an ebay_publish job for retry on a generic, non-quota, non-seller-setup error", async () => {
    listConnectedAccountIdsMock.mockResolvedValue([]); // "No eBay account connected" -- a plain Error
    claimJobsMock.mockResolvedValue([
      { id: "job-3", type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 },
    ]);

    const result = await handler();

    expect(failJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-3", expect.stringContaining("No eBay account connected"));
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 0, failed: 1 });
  });
  describe("an approval covers only what was approved", () => {
    const job = (attempts: number, approvedContent?: string) => [
      { id: "job-a", type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1", approvedContent }, attempts, maxAttempts: 5 },
    ];
    const run = async (row: object, attempts: number, approvedContent?: string) => {
      handlerFakeDb = createFakeDb([[product], [{ externalId: null, publishedAt: null, ...row }]]);
      claimJobsMock.mockResolvedValue(job(attempts, approvedContent));
      createEbayAdapterMock.mockClear();
      getEbayListingSetupMock.mockClear();
      return handler();
    };

    it("does not list a draft changed since: the seller is asked to look again", async () => {
      expect(await run({ status: "pending_approval" }, 0, "approved-0")).toEqual({ processed: 1, failed: 0 });
      expect(getEbayListingSetupMock).not.toHaveBeenCalled();
      expect(handlerFakeDb.setMock).toHaveBeenCalledWith({ lastError: expect.stringContaining("承認したあとに"), updatedAt: expect.any(Date) });
      expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-a");
      expect(recordSyncErrorMock).not.toHaveBeenCalled();
    });

    it("keeps eBay's reason on screen while the seller corrects a refused listing", async () => {
      await run({ status: "error" }, 1, "approved-0");
      expect(getEbayListingSetupMock).not.toHaveBeenCalled();
      expect(handlerFakeDb.setMock).not.toHaveBeenCalled();
      expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-a");
    });

    it.each([["the approved draft", "approved-1"], ["a job queued before this existed", undefined]])("goes on with %s", async (_name, key) => {
      await run({ status: "pending_approval" }, 0, key);
      expect(getEbayListingSetupMock).toHaveBeenCalled();
    });

    it.each([
      [400, 0, false],
      [400, 1, true],
      [503, 1, false],
      [429, 1, false],
    ])("eBay's answer %i on attempt index %i ends the approval: %s", async (status, attempts, ends) => {
      getEbayListingSetupMock.mockRejectedValueOnce(new EbayApiError(status, JSON.stringify({ errors: [{ errorId: 25002, message: "The title is too long." }] })));
      await run({ status: "error" }, attempts, "approved-1");
      expect(completeJobMock).toHaveBeenCalledTimes(ends ? 1 : 0);
      expect(failJobMock).toHaveBeenCalledTimes(ends ? 0 : 1);
      expect(recordSyncErrorMock).toHaveBeenCalledTimes(1);
    });
  });

  it("holds an item with variations for the seller with the reason, and waits without a failure when BASE's limit is spent", async () => {
    const publishJob = (id: string) => [{ id, type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 }];
    listConnectedAccountIdsMock.mockRejectedValueOnce(new BaseItemHoldError("variations"));
    claimJobsMock.mockResolvedValueOnce(publishJob("job-v"));
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
    expect(recordSyncErrorMock).toHaveBeenCalledWith(handlerFakeDb, expect.objectContaining({ errorCode: "base_item_hold", errorMessage: "種類がある商品" }));
    expect(handlerFakeDb.setMock).toHaveBeenCalledWith(expect.objectContaining({ status: "pending_approval", lastError: "種類がある商品" }));
    expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-v");

    recordSyncErrorMock.mockClear();
    deferJobMock.mockClear();
    listConnectedAccountIdsMock.mockRejectedValueOnce(new BaseCheckDeferredError());
    claimJobsMock.mockResolvedValueOnce(publishJob("job-q"));
    expect(await handler()).toEqual({ processed: 0, failed: 0 });
    expect(deferJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-q", expect.any(Date), expect.any(String));
    expect(recordSyncErrorMock).not.toHaveBeenCalled();
    expect(failJobMock).not.toHaveBeenCalled();
  });

  it("holds an ebay_publish whose condition the category does not take, without a retry", async () => {
    const error = new ConditionNotAllowedError({ status: "not_allowed", allowed: ["NEW"] });
    listConnectedAccountIdsMock.mockRejectedValueOnce(error);
    claimJobsMock.mockResolvedValueOnce([
      { id: "job-c", type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 },
    ]);
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      handlerFakeDb,
      expect.objectContaining({ errorCode: "ebay_condition_not_allowed", payload: { jobId: "job-c", status: "not_allowed", allowed: ["NEW"] } }),
    );
    expect(handlerFakeDb.setMock).toHaveBeenCalledWith(expect.objectContaining({ status: "pending_approval", lastError: error.message }));
    expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-c");
    expect(failJobMock).not.toHaveBeenCalled();
  });

  it("holds an ebay_publish of a shop that has not finished its eBay settings, without a retry", async () => {
    listConnectedAccountIdsMock.mockRejectedValueOnce(new ListingSetupMissingError());
    claimJobsMock.mockResolvedValueOnce([
      { id: "job-l", type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 },
    ]);
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
    expect(recordSyncErrorMock).toHaveBeenCalledWith(handlerFakeDb, expect.objectContaining({ errorCode: "ebay_listing_setup_missing" }));
    expect(handlerFakeDb.setMock).toHaveBeenCalledWith(expect.objectContaining({ status: "pending_approval" }));
    expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-l");
  });

  it("holds an ebay_publish eBay would charge a higher fee for, showing the amount, without a retry", async () => {
    listConnectedAccountIdsMock.mockRejectedValueOnce(new ListingFeeTooHighError(2000));
    claimJobsMock.mockResolvedValueOnce([
      { id: "job-f", type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 },
    ]);
    expect(await handler()).toEqual({ processed: 1, failed: 0 });
    expect(recordSyncErrorMock).toHaveBeenCalledWith(handlerFakeDb, expect.objectContaining({ errorCode: "ebay_listing_fee_hold", errorMessage: expect.stringContaining("$20.00") }));
    expect(handlerFakeDb.setMock).toHaveBeenCalledWith(expect.objectContaining({ status: "pending_approval", lastError: expect.stringContaining("$20.00") }));
    expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-f");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(RESOLVED_BY_PUBLISH).toContain("ebay_listing_fee_hold");
  });

  it("holds an ebay_publish whose photos are all too small for approval again, without a retry", async () => {
    const plan = { use: [], tooSmall: ["u1", "u2"], overLimit: [], unmeasured: [] };
    listConnectedAccountIdsMock.mockRejectedValue(new NoUsableImagesError(plan));
    claimJobsMock.mockResolvedValue([
      { id: "job-4", type: "ebay_sync", payload: { type: "ebay_publish", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 },
    ]);

    const result = await handler();

    expect(recordSyncErrorMock).toHaveBeenCalledWith(handlerFakeDb, expect.objectContaining({ errorCode: "ebay_images_too_small" }));
    expect(completeJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-4");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 1, failed: 0 });
  });

  it("records a failed admin edit on its eBay target, and still retries the job", async () => {
    settleChangeTargetMock.mockClear();
    listConnectedAccountIdsMock.mockResolvedValue([]);
    claimJobsMock.mockResolvedValue([
      { id: "job-6", type: "ebay_sync", payload: { type: "ebay_update", tenantId: TENANT_ID, productId: "p1", changeId: "chg-1" }, attempts: 0, maxAttempts: 5 },
    ]);

    await handler();

    expect(settleChangeTargetMock).toHaveBeenCalledWith(handlerFakeDb, TENANT_ID, "chg-1", "ebay", "failed", expect.stringContaining("No eBay account connected"));
    expect(failJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-6", expect.any(String));
  });

  it("leaves an admin edit's eBay target alone when the sync is only deferred", async () => {
    settleChangeTargetMock.mockClear();
    listConnectedAccountIdsMock.mockRejectedValue(new ImageMeasureDeferredError(20));
    claimJobsMock.mockResolvedValue([
      { id: "job-7", type: "ebay_sync", payload: { type: "ebay_update", tenantId: TENANT_ID, productId: "p1", changeId: "chg-2" }, attempts: 0, maxAttempts: 5 },
    ]);

    await handler();

    expect(settleChangeTargetMock).not.toHaveBeenCalled();
  });

  it("defers a sync that ran out of fetch budget for measuring photos, spending no attempt", async () => {
    deferJobMock.mockClear();
    listConnectedAccountIdsMock.mockRejectedValue(new ImageMeasureDeferredError(20));
    claimJobsMock.mockResolvedValue([
      { id: "job-5", type: "ebay_sync", payload: { type: "ebay_update", tenantId: TENANT_ID, productId: "p1" }, attempts: 0, maxAttempts: 5 },
    ]);

    const result = await handler();

    expect(deferJobMock).toHaveBeenCalledWith(handlerFakeDb, "job-5", expect.any(Date), expect.stringContaining("deferred"));
    expect(failJobMock).not.toHaveBeenCalled();
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 0, failed: 0 });
  });
});

describe("the no-usable-photos message", () => {
  it("starts the way the clean-up of outdated photo errors looks for (NO_USABLE_IMAGES_PREFIX)", () => {
    const error = new NoUsableImagesError({ use: [], tooSmall: ["https://x/1.jpg"], overLimit: [], unmeasured: [] });
    expect(error.message.startsWith("eBayに載せられる写真がありません")).toBe(true);
  });
});
