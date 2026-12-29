import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IdempotencyStore } from "@ai-ec/core";

const generateEbayListingMock = vi.fn();
const createAIModelClientMock = vi.fn(() => ({}));
const createPlatformAiClientMock = vi.fn((..._args: unknown[]) => createAIModelClientMock());
class FakeAiCapacityError extends Error {
  constructor(
    readonly reason: "busy" | "free_pool_spent",
    readonly retryAt: Date,
  ) {
    super(reason);
  }
}
vi.mock("@ai-ec/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ai-ec/ai")>()),
  AiCapacityError: FakeAiCapacityError,
  generateEbayListing: (...args: unknown[]) => generateEbayListingMock(...args),
  meterModelClient: (client: unknown) => ({ client, calls: [{ model: "gemini-2.5-flash", usage: { inputTokens: 2500, outputTokens: 1200 } }] }),
}));

const getTenantBillingStatusMock = vi.fn().mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
const RESERVATION = { tenantId: "tenant-a", reservedAt: new Date(), reservedMilliJpy: 3600 };
const admitAiProcessingMock = vi.fn().mockResolvedValue({ ok: true, reservation: RESERVATION });
const admitAiTranslationMock = vi.fn().mockResolvedValue({ ok: true, reservation: RESERVATION });
const settleAiTranslationMock = vi.fn().mockResolvedValue(20);
const translationCache = new Map<string, string>();
const releaseAiProcessingMock = vi.fn().mockResolvedValue(undefined);
const settleAiCallsMock = vi.fn().mockResolvedValue(600);
const deferJobMock = vi.fn().mockResolvedValue(undefined);
const upsertListingHoldMock = vi.fn().mockResolvedValue(undefined);
const clearListingHoldMock = vi.fn().mockResolvedValue(undefined);
// Default: the rules cannot translate the title, so the AI path below runs as before V14.4.
const buildRuleDraftMock = vi.fn();
vi.mock("./rule-draft.js", () => ({
  buildRuleDraft: (...args: unknown[]) => buildRuleDraftMock(...args),
  createTaxonomyClient: async () => null,
  memoizedLearned: () => async () => new Map(),
  newRuleRunStats: () => ({ taxonomyCalls: 0, taxonomyCacheHits: 0, learnedHits: 0 }),
}));
const OFF_POLICY = { enabled: false, acknowledgedListingFees: false, minPriceJpy: null, maxPriceJpy: null, maxPerDay: 50, allowSellerStatedBrands: false };
const ON_POLICY = { ...OFF_POLICY, enabled: true, acknowledgedListingFees: true };
const getAutoPublishPolicyMock = vi.fn().mockResolvedValue(OFF_POLICY);
const settleScheduledPublishMock = vi.fn().mockResolvedValue("none");
const tryReserveAutoPublishSlotMock = vi.fn().mockResolvedValue(true);
const enqueueMock = vi.fn().mockResolvedValue(undefined);
const getServiceStateMock = vi.fn().mockResolvedValue({ serviceMode: "normal", signupsOpen: true, reason: null });
const PROFIT_POLICY = {
  ebayFees: [{ label: "fee", rateBps: 1325, fixedUsdCents: 40 }],
  payoutFxSpreadBps: 200,
  costBasis: "product_cost",
  baseFeeRateBps: 0,
  baseFeeFixedJpy: 0,
  minimumProfitJpy: 500,
  targetMarkupBps: 3000,
  repricing: { enabled: false, maxIncreaseBps: 1000, maxDecreaseBps: 0, driftThresholdBps: 300, markdown: { enabled: false, afterDays: 30, stepBps: 500, everyDays: 14 }, maxChangesPerDay: 50, onLoss: "hold" },
  confirmedAt: "2026-12-14T00:00:00.000Z",
};
const getProfitPolicyMock = vi.fn();
const loadGuardProductMock = vi.fn();
const getFxQuoteMock = vi.fn();

vi.mock("@ai-ec/db", async (importOriginal) => ({
  approvedContentKey: async () => "approved-1",
  settleScheduledPublish: (...args: unknown[]) => settleScheduledPublishMock(...args),
  sellerMustConfirm: (await importOriginal<typeof import("@ai-ec/db")>()).sellerMustConfirm,
  // The real rule for keeping the merchant's English through a regeneration.
  keptHumanEnglish: (await importOriginal<typeof import("@ai-ec/db")>()).keptHumanEnglish,
  keptSellerChoices: (await importOriginal<typeof import("@ai-ec/db")>()).keptSellerChoices,
  readTaxonomyCache: async (_db: unknown, key: string) => translationCache.get(key),
  writeTaxonomyCache: async (_db: unknown, key: string, value: string) => void translationCache.set(key, value),
  getProfitPolicy: (...args: unknown[]) => getProfitPolicyMock(...args),
  loadGuardProduct: (...args: unknown[]) => loadGuardProductMock(...args),
  getServiceState: (...args: unknown[]) => getServiceStateMock(...args),
  getAutoPublishPolicy: (...args: unknown[]) => getAutoPublishPolicyMock(...args),
  tryReserveAutoPublishSlot: (...args: unknown[]) => tryReserveAutoPublishSlotMock(...args),
  nextAiAdmissionTime: (reason: string) => new Date(reason === "daily_limit" ? "2026-12-08T15:00:00Z" : "2027-01-01T00:00:00Z"),
  aiListingDraft: {},
  channelListings: { productId: "productId", channel: "channel" },
  productMaster: { id: "id" },
  getTenantBillingStatus: (...args: unknown[]) => getTenantBillingStatusMock(...args),
  upsertListingHold: (...args: unknown[]) => upsertListingHoldMock(...args),
  clearListingHold: (...args: unknown[]) => clearListingHoldMock(...args),
  closeFailedRewrites: async () => undefined,
}));

const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
const resolveProductSyncErrorsMock = vi.fn().mockResolvedValue(0);
const claimJobsMock = vi.fn();
const completeJobMock = vi.fn().mockResolvedValue(undefined);
const failJobMock = vi.fn().mockResolvedValue(undefined);

function fakeIdempotencyStore(): IdempotencyStore {
  return {
    tryClaim: async () => null,
    complete: async () => undefined,
    fail: async () => undefined,
  };
}

const readBaseItemCategoriesMock = vi.fn();
vi.mock("@ai-ec/lambda-shared", () => ({
  readBaseItemCategories: (...args: unknown[]) => readBaseItemCategoriesMock(...args),
  TRANSLATION_CACHE_MAX_AGE_MS: 365 * 86_400_000,
  translationKey: (tenantId: string, phrase: string) => `tr:v1:${tenantId}:${phrase}`,
  getDb: vi.fn(() => fakeDb),
  getIdempotencyStore: vi.fn(() => fakeIdempotencyStore()),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  recordRepeatedSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  resolveProductSyncErrors: (...args: unknown[]) => resolveProductSyncErrorsMock(...args),
  claimJobs: (...args: unknown[]) => claimJobsMock(...args),
  completeJob: (...args: unknown[]) => completeJobMock(...args),
  failJob: (...args: unknown[]) => failJobMock(...args),
  deferJob: (...args: unknown[]) => deferJobMock(...args),
  enqueue: (...args: unknown[]) => enqueueMock(...args),
  getQueueUrls: () => ({ ebaySync: "ebay_sync" }),
  admitAiProcessing: (...args: unknown[]) => admitAiProcessingMock(...args),
  admitAiTranslation: (...args: unknown[]) => admitAiTranslationMock(...args),
  settleAiTranslation: (...args: unknown[]) => settleAiTranslationMock(...args),
  releaseAiProcessing: (...args: unknown[]) => releaseAiProcessingMock(...args),
  settleAiCalls: (...args: unknown[]) => settleAiCallsMock(...args),
  aiRefusalMessage: (reason: string) => `refused: ${reason}`,
  aiCapacityMessage: () => "free pool spent",
  createPlatformAiClient: (...args: unknown[]) => createPlatformAiClientMock(...args),
  getFxQuote: (...args: unknown[]) => getFxQuoteMock(...args),
}));

const PRODUCT = {
  id: "product-1",
  tenantId: "tenant-a",
  title: "T-Shirt",
  descriptionJa: "desc",
  brand: null,
  material: null,
  sizeLabel: null,
  priceJpy: 3000,
  images: ["https://img.example/1.jpg"],
  contentHash: "hash-1",
  sourceChannel: "base",
};

let fakeDb: ReturnType<typeof createFakeDb>;

function createFakeDb(product: Record<string, unknown> = PRODUCT) {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [product],
          orderBy: () => ({ limit: async () => [product] }),
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoNothing: async () => undefined,
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => undefined,
      }),
    }),
  };
}

const RULE_LISTING = {
  titleEn: "Ball Bead Bracelet",
  descriptionHtmlEn: "<h2>Ball Bead Bracelet</h2>",
  categoryCandidates: [{ ebayCategoryId: "123", label: "Bracelets" }],
  itemSpecifics: { Brand: "Unbranded", Metal: "Sterling Silver" },
  condition: "USED_VERY_GOOD",
  seoKeywords: [],
  suggestedPriceUsd: null,
  confidenceFlags: { brand: "unknown", material: "unknown", size: "unknown", authenticity: "uncertain", condition: "confirmed" },
  needsHumanReview: true,
  reviewNotes: [],
};

const { handler } = await import("./handler.js");

function job(tenantId: string, productId: string, id = "job-1") {
  return { id, type: "ai_generate", payload: { type: "ai_generate", tenantId, productId }, attempts: 0, maxAttempts: 5 };
}

describe("ai-generate-worker handler", () => {
  beforeEach(() => {
    fakeDb = createFakeDb();
    generateEbayListingMock.mockReset().mockResolvedValue({
      titleEn: "T-Shirt",
      descriptionHtmlEn: "<p>desc</p>",
      categoryCandidates: [],
      itemSpecifics: {},
      condition: "NEW",
      seoKeywords: [],
      suggestedPriceUsd: null,
      confidenceFlags: {},
      needsHumanReview: true,
      reviewNotes: [],
    });
    getTenantBillingStatusMock.mockClear().mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
    admitAiProcessingMock.mockClear().mockResolvedValue({ ok: true, reservation: RESERVATION });
    releaseAiProcessingMock.mockClear();
    settleAiCallsMock.mockClear();
    deferJobMock.mockClear();
    upsertListingHoldMock.mockClear();
    clearListingHoldMock.mockClear();
    createAIModelClientMock.mockClear().mockImplementation(() => ({}));
    buildRuleDraftMock.mockReset().mockResolvedValue({ ok: false, gaps: ["untranslated_title"], missingAspects: [] });
    getAutoPublishPolicyMock.mockClear().mockResolvedValue(OFF_POLICY);
    getProfitPolicyMock.mockReset().mockResolvedValue(PROFIT_POLICY);
    loadGuardProductMock.mockReset().mockResolvedValue({ priceJpy: 3000, costJpy: 1500, intlShipping: { jpy: 1500 }, domesticShippingJpy: null });
    getFxQuoteMock.mockReset().mockResolvedValue({ usdPerJpy: 1 / 150, rateDate: new Date().toISOString().slice(0, 10), fetchedAt: new Date() });
    tryReserveAutoPublishSlotMock.mockClear().mockResolvedValue(true);
    enqueueMock.mockClear();
    recordAuditLogMock.mockClear();
    recordSyncErrorMock.mockClear();
    resolveProductSyncErrorsMock.mockClear();
    claimJobsMock.mockReset().mockResolvedValue([job("tenant-a", "product-1")]);
    completeJobMock.mockClear();
    failJobMock.mockClear();
  });

  describe("V16 translation-only path", () => {
    const JA = { ...PRODUCT, title: "南部鉄器 急須", descriptionJa: "未使用品です。" };
    const model = (answer: unknown) => ({ generateJson: vi.fn().mockResolvedValue(answer) });
    beforeEach(() => {
      translationCache.clear();
      admitAiTranslationMock.mockClear().mockResolvedValue({ ok: true, reservation: RESERVATION });
      settleAiTranslationMock.mockClear();
    });

    it("translates only the missing words with a small reservation, then the rules finish the draft", async () => {
      fakeDb = createFakeDb(JA);
      const m = model({ translations: { 南部鉄器: "Nambu Cast Iron", 急須: "Teapot" } });
      createAIModelClientMock.mockImplementation(() => m);
      buildRuleDraftMock
        .mockResolvedValueOnce({ ok: false, gaps: ["untranslated_title"], missingAspects: [] })
        .mockResolvedValueOnce({ ok: true, listing: RULE_LISTING }) // pre-check, words pending
        .mockResolvedValueOnce({ ok: true, listing: RULE_LISTING });

      const result = await handler();

      expect(result.outcomes).toMatchObject({ translation: 1, ai: 0 });
      expect(admitAiTranslationMock).toHaveBeenCalledTimes(1);
      expect(admitAiProcessingMock).not.toHaveBeenCalled();
      expect(generateEbayListingMock).not.toHaveBeenCalled();
      // 急須 is already in the built-in glossary: only the unknown word is sent.
      expect(JSON.parse(m.generateJson.mock.calls[0]![0].user)).toEqual({ phrases: ["南部鉄器"] });
      expect((buildRuleDraftMock.mock.calls[1]![4] as Record<string, string>)["南部鉄器"]).not.toBe("Nambu Cast Iron");
      const glossary = buildRuleDraftMock.mock.calls[2]![4] as Record<string, string>;
      expect(glossary["南部鉄器"]).toBe("Nambu Cast Iron");
      expect(settleAiTranslationMock).toHaveBeenCalledTimes(1);
      expect([...translationCache.keys()]).toEqual(["tr:v1:tenant-a:南部鉄器"]);
    });

    it("does not pay for a translation that could not finish the draft (no category rule): full AI draft as before V16", async () => {
      fakeDb = createFakeDb({ ...PRODUCT, title: "ポケモンカード 25枚セット", descriptionJa: "未使用品です。" });
      const m = model({ translations: { ポケモンカード: "Pokemon Card" } });
      createAIModelClientMock.mockImplementation(() => m);
      buildRuleDraftMock.mockResolvedValue({ ok: false, gaps: ["untranslated_title"], missingAspects: [] });

      const result = await handler();

      expect(admitAiTranslationMock).not.toHaveBeenCalled();
      expect(m.generateJson).not.toHaveBeenCalled();
      expect(result.outcomes.translation).toBe(0);
      expect(admitAiProcessingMock).toHaveBeenCalledTimes(1);
    });

    it("does not pay for a translation when the eBay category step would still fail with the words pending", async () => {
      fakeDb = createFakeDb(JA);
      const m = model({ translations: { 南部鉄器: "Nambu Cast Iron" } });
      createAIModelClientMock.mockImplementation(() => m);
      buildRuleDraftMock.mockResolvedValue({ ok: false, gaps: ["untranslated_title"], missingAspects: [] });
      buildRuleDraftMock.mockResolvedValueOnce({ ok: false, gaps: ["untranslated_title"], missingAspects: [] });
      buildRuleDraftMock.mockResolvedValueOnce({ ok: false, gaps: ["category_unverified"], missingAspects: [] });

      const result = await handler();

      expect(m.generateJson).not.toHaveBeenCalled();
      expect(admitAiTranslationMock).not.toHaveBeenCalled();
      expect(admitAiProcessingMock).toHaveBeenCalledTimes(1);
      expect(result.outcomes.translation).toBe(0);
    });

    it("uses cached words without any AI call", async () => {
      fakeDb = createFakeDb(JA);
      translationCache.set("tr:v1:tenant-a:南部鉄器", "Nambu Cast Iron");
      buildRuleDraftMock
        .mockResolvedValueOnce({ ok: false, gaps: ["untranslated_title"], missingAspects: [] })
        .mockResolvedValueOnce({ ok: true, listing: RULE_LISTING });

      const result = await handler();

      expect(result.outcomes.translation).toBe(1);
      expect(admitAiTranslationMock).not.toHaveBeenCalled();
    });

    it("an unusable answer is not used (audited) and the product continues on the pre-V16 path", async () => {
      fakeDb = createFakeDb(JA);
      createAIModelClientMock.mockImplementation(() => model({ translations: { 南部鉄器: "Brand New Nambu", 急須: "Teapot" } }));
      buildRuleDraftMock
        .mockResolvedValueOnce({ ok: false, gaps: ["untranslated_title"], missingAspects: [] })
        .mockResolvedValueOnce({ ok: true, listing: RULE_LISTING }) // pre-check passes
        .mockResolvedValue({ ok: false, gaps: ["untranslated_title"], missingAspects: [] });

      const result = await handler();

      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "ai_translation_rejected" }));
      expect(translationCache.size).toBe(0);
      expect(result.outcomes.translation).toBe(0);
      expect(admitAiProcessingMock).toHaveBeenCalledTimes(1); // full AI listing, as before V16
    });
  });

  describe("reading the photos for what BASE does not say", () => {
    const STYLE = { name: "Style", required: true, selectionOnly: false, multi: false, values: ["Beaded", "Unknown"] };
    const WITH_PHOTO = { ...PRODUCT, descriptionJa: "ビーズのブレスレット", images: ["https://base-ec2.akamaized.net/images/item/origin/a.jpg"] };
    const answer = { sameItem: true, aspects: [{ name: "Style", value: "Beaded", basis: "visible", readText: null }] };
    const photoModel = { generateJson: vi.fn() };
    beforeEach(() => {
      translationCache.clear();
      fakeDb = createFakeDb(WITH_PHOTO);
      photoModel.generateJson.mockReset().mockResolvedValue(answer);
      createAIModelClientMock.mockImplementation(() => photoModel);
      createPlatformAiClientMock.mockClear();
      buildRuleDraftMock.mockReset().mockResolvedValue({ ok: true, listing: RULE_LISTING, openAspects: [STYLE] });
    });

    it("asks once on the free pool only, then drafts again with the answer, and remembers it", async () => {
      expect((await handler()).outcomes.rules).toBe(1);
      expect(createPlatformAiClientMock).toHaveBeenCalledWith(fakeDb, process.env, expect.objectContaining({ plan: "standard" }), "photo", { freeOnly: true });
      expect(photoModel.generateJson).toHaveBeenCalledTimes(1);
      expect(photoModel.generateJson.mock.calls[0]![0].user).toContain("ビーズのブレスレット");
      expect(settleAiCallsMock).toHaveBeenCalledTimes(1);
      expect(buildRuleDraftMock.mock.calls.at(-1)![2]).toMatchObject({ photoAspects: { Style: "Beaded" } });

      await handler();
      expect(photoModel.generateJson).toHaveBeenCalledTimes(1);
      expect(admitAiProcessingMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["the AI is busy", () => photoModel.generateJson.mockRejectedValue(new FakeAiCapacityError("busy", new Date())), 1],
      ["the answer is unreadable", () => photoModel.generateJson.mockResolvedValue({ nope: true }), 1],
      ["the allowance is used up", () => admitAiProcessingMock.mockResolvedValue({ ok: false, reason: "daily_limit" }), 0],
      ["AI is paused", () => getServiceStateMock.mockResolvedValueOnce({ serviceMode: "protect", signupsOpen: true, reason: null }), 0],
      ["the shop is on the Free plan", () => getTenantBillingStatusMock.mockResolvedValue({ plan: "free", status: "active", stripeCustomerId: null }), 0],
      ["the photos are not public", () => (fakeDb = createFakeDb(PRODUCT)), 0],
    ])("still drafts by rules when %s", async (_why, arrange, released) => {
      arrange();
      const result = await handler();
      expect(result).toMatchObject({ failed: 0, outcomes: { rules: 1, ai: 0, held: 0 } });
      expect(deferJobMock).not.toHaveBeenCalled();
      expect(releaseAiProcessingMock).toHaveBeenCalledTimes(released);
      expect(translationCache.size).toBe(0);
      expect(buildRuleDraftMock).toHaveBeenCalledTimes(1);
    });
  });

  it("reserves quota before generating, settles the measured cost and never releases it on success", async () => {
    const result = await handler();

    expect(admitAiProcessingMock).toHaveBeenCalledWith(fakeDb, "tenant-a", expect.objectContaining({ plan: "standard" }), process.env);
    expect(generateEbayListingMock).toHaveBeenCalledTimes(1);
    expect(settleAiCallsMock).toHaveBeenCalledWith(
      fakeDb,
      RESERVATION,
      [{ model: "gemini-2.5-flash", usage: { inputTokens: 2500, outputTokens: 1200 } }],
      process.env,
    );
    expect(releaseAiProcessingMock).not.toHaveBeenCalled();
    expect(completeJobMock).toHaveBeenCalledWith(fakeDb, "job-1");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ processed: 1, failed: 0, outcomes: { rules: 0, ai: 1, held: 0 } });
  });

  it("takes this product's earlier drafting failures off the list once its text is made", async () => {
    resolveProductSyncErrorsMock.mockRejectedValueOnce(new Error("connection reset"));
    // Not being able to close them is no reason to draft (and pay for) it again.
    expect(await handler()).toMatchObject({ processed: 1, failed: 0 });
    expect(resolveProductSyncErrorsMock).toHaveBeenCalledWith(fakeDb, {
      tenantId: "tenant-a",
      productId: PRODUCT.id,
      channel: "ebay",
      errorCodes: ["ai_generate_failed", "ai_quota_exceeded", "ai_free_pool_spent"],
    });
    expect(failJobMock).not.toHaveBeenCalled();
  });

  it.each([
    ["daily_limit", "2026-12-08T15:00:00.000Z"],
    ["monthly_limit", "2027-01-01T00:00:00.000Z"],
    ["cost_budget", "2027-01-01T00:00:00.000Z"],
  ])("on %s, skips generation and defers the job until the limit resets (never drops or retries it)", async (reason, resumeAt) => {
    admitAiProcessingMock.mockResolvedValue({ ok: false, reason });

    const result = await handler();

    expect(generateEbayListingMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({
        tenantId: "tenant-a",
        errorCode: "ai_quota_exceeded",
        payload: expect.objectContaining({ reason, resumeAt }),
      }),
    );
    // Only this job waits: since V14.4 the rest of the tenant's backlog lists by rules.
    expect(deferJobMock).toHaveBeenCalledWith(fakeDb, "job-1", new Date(resumeAt), `ai ${reason}`);
    expect(deferJobMock).toHaveBeenCalledTimes(1);
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(failJobMock).not.toHaveBeenCalled();
    expect(resolveProductSyncErrorsMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ processed: 0, failed: 0 });
  });

  it("asks for the AI client of the tenant's own plan (the Free plan's never holds a paid key)", async () => {
    getTenantBillingStatusMock.mockResolvedValueOnce({ plan: "free", status: "active", stripeCustomerId: null });
    await handler();
    expect(createPlatformAiClientMock).toHaveBeenCalledWith(fakeDb, process.env, expect.objectContaining({ plan: "free" }), "text");
  });

  it.each([
    ["busy", "2026-12-19T09:01:00.000Z", false],
    ["free_pool_spent", "2026-12-20T08:00:00.000Z", true],
  ] as const)("when the free pool is %s, waits until %s without spending an attempt or the reservation", async (reason, at, reported) => {
    generateEbayListingMock.mockRejectedValueOnce(new FakeAiCapacityError(reason, new Date(at)));

    const result = await handler();

    expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, RESERVATION);
    expect(deferJobMock).toHaveBeenCalledWith(fakeDb, "job-1", new Date(at), `ai ${reason}`);
    expect(failJobMock).not.toHaveBeenCalled();
    expect(completeJobMock).not.toHaveBeenCalled();
    const reports = recordSyncErrorMock.mock.calls.filter((c) => (c[1] as { errorCode: string }).errorCode === "ai_free_pool_spent");
    expect(reports).toHaveLength(reported ? 1 : 0);
    expect(result).toMatchObject({ processed: 0, failed: 0 });
  });

  it("in protect mode (V14.1) still lists by rules but defers products that need AI", async () => {
    getServiceStateMock.mockResolvedValue({ serviceMode: "protect", signupsOpen: false, reason: "funds" });
    claimJobsMock.mockResolvedValue([job("tenant-a", "product-1", "job-1"), job("tenant-a", "product-1", "job-2")]);
    buildRuleDraftMock.mockResolvedValueOnce({ ok: true, listing: RULE_LISTING }).mockResolvedValueOnce({ ok: false, gaps: ["untranslated_title"], missingAspects: [] });
    const result = await handler();
    getServiceStateMock.mockResolvedValue({ serviceMode: "normal", signupsOpen: true, reason: null });
    expect(result).toMatchObject({ processed: 1, failed: 0, outcomes: { rules: 1, ai: 0, held: 0 } });
    expect(generateEbayListingMock).not.toHaveBeenCalled();
    expect(admitAiProcessingMock).not.toHaveBeenCalled();
    expect(deferJobMock).toHaveBeenCalledWith(fakeDb, "job-2", expect.any(Date), "ai protect mode");
  });

  describe("rules first (V14.4)", () => {
    it("lists by rules with no AI call, no AI allowance used and no key needed", async () => {
      createAIModelClientMock.mockImplementation(() => {
        throw new Error("GEMINI_API_KEY is required");
      });
      const insertValuesMock = vi.fn(() => ({ onConflictDoNothing: async () => undefined }));
      fakeDb.insert = vi.fn(() => ({ values: insertValuesMock }));
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });

      const result = await handler();

      expect(result).toMatchObject({ processed: 1, failed: 0, outcomes: { rules: 1, ai: 0, held: 0 } });
      expect(generateEbayListingMock).not.toHaveBeenCalled();
      expect(admitAiProcessingMock).not.toHaveBeenCalled();
      expect(insertValuesMock).toHaveBeenCalledWith(expect.objectContaining({ titleEn: "Ball Bead Bracelet", generationSource: "rules", promptVersion: "rules-v1" }));
      expect(insertValuesMock).toHaveBeenCalledWith(expect.objectContaining({ channel: "ebay", status: "pending_approval" }));
      expect(clearListingHoldMock).toHaveBeenCalledWith(fakeDb, "product-1");
    });

    it("auto-publishes a rule draft under the merchant's pre-approved conditions", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });
      await handler();
      expect(enqueueMock).toHaveBeenCalledWith("ebay_sync", { type: "ebay_publish", tenantId: "tenant-a", productId: "product-1", auto: true, approvedContent: "approved-1" }, "tenant-a:ebay-publish:product-1");
    });

    describe("the kind of item from the shop's category on BASE", () => {
      const UNCLEAR = { ok: false, gaps: ["no_category_rule"], missingAspects: [], analysis: { categoryFromShop: false } };
      const FROM_SHOP = { ok: true, listing: RULE_LISTING, analysis: { categoryFromShop: true } };
      const RING = { own: ["リング"], above: [] };
      beforeEach(() => readBaseItemCategoriesMock.mockReset().mockResolvedValue(RING));

      it("drafts with it, calls no AI, and leaves the publish to the seller", async () => {
        getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
        buildRuleDraftMock.mockResolvedValueOnce(UNCLEAR).mockResolvedValueOnce(FROM_SHOP);
        expect(await handler()).toMatchObject({ outcomes: { rules: 1, ai: 0, held: 0 } });
        expect(readBaseItemCategoriesMock).toHaveBeenCalledTimes(1);
        expect(buildRuleDraftMock).toHaveBeenLastCalledWith(fakeDb, "tenant-a", expect.objectContaining({ shopCategories: RING }), expect.anything(), undefined);
        expect(generateEbayListingMock).not.toHaveBeenCalled();
        expect(enqueueMock).not.toHaveBeenCalled();
        expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "ebay_auto_publish_held", after: expect.objectContaining({ reasons: ["category_from_shop"] }) }));
      });

      it("goes on as before when BASE has none or cannot be asked, and asks once", async () => {
        for (const answer of [null, { own: [], above: [] }]) {
          readBaseItemCategoriesMock.mockReset().mockResolvedValue(answer);
          generateEbayListingMock.mockClear();
          buildRuleDraftMock.mockReset().mockResolvedValue(UNCLEAR);
          expect(await handler()).toMatchObject({ outcomes: { ai: 1 } });
          expect(readBaseItemCategoriesMock).toHaveBeenCalledTimes(1);
          expect(buildRuleDraftMock).toHaveBeenCalledTimes(1);
        }
      });

      it("does not ask BASE when the name says what it is", async () => {
        buildRuleDraftMock.mockResolvedValueOnce({ ok: true, listing: RULE_LISTING });
        await handler();
        buildRuleDraftMock.mockResolvedValueOnce({ ok: false, gaps: ["condition_not_stated"], missingAspects: [] });
        await handler();
        expect(readBaseItemCategoriesMock).not.toHaveBeenCalled();
      });
    });

    it("holds for the merchant, without asking AI, when a fact only they can give is missing", async () => {
      buildRuleDraftMock.mockResolvedValue({ ok: false, gaps: ["condition_not_stated", "untranslated_title"], missingAspects: [] });
      const result = await handler();
      expect(result).toMatchObject({ processed: 1, outcomes: { held: 1 } });
      expect(generateEbayListingMock).not.toHaveBeenCalled();
      expect(upsertListingHoldMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ productId: "product-1", gaps: ["condition_not_stated", "untranslated_title"], reason: "needs_merchant" }),
      );
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "listing_held_for_review" }));
    });

    it("holds as ai_unavailable when AI could help but no key is configured", async () => {
      createAIModelClientMock.mockImplementation(() => {
        throw new Error("GEMINI_API_KEY is required");
      });
      buildRuleDraftMock.mockResolvedValue({ ok: false, gaps: ["missing_required_aspects"], missingAspects: ["Type"] });
      const result = await handler();
      expect(result).toMatchObject({ processed: 1, failed: 0, outcomes: { held: 1 } });
      expect(upsertListingHoldMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ missingAspects: ["Type"], reason: "ai_unavailable" }));
    });

    function sequencedSelect(results: unknown[][]) {
      let i = 0;
      const next = async () => results[i++] ?? [];
      return () => ({ from: () => ({ where: () => ({ limit: next, orderBy: () => ({ limit: next }) }) }) });
    }

    it("never overwrites a listing the merchant linked by hand with the first draft", async () => {
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });
      // product, no previous draft, live eBay listing
      fakeDb.select = sequencedSelect([[PRODUCT], [], [{ status: "published", externalId: "base-1" }]]) as never;
      const set = vi.fn((_values: unknown) => ({ where: async () => undefined }));
      fakeDb.update = (() => ({ set })) as never;
      await handler();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "ebay_update_held_linked_listing" }));
      // Nothing waits for an approval: approving would do nothing, and it would sit in 確認待ち.
      expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ status: "active" }));
    });

    it("updates a live listing this platform drafted before when the content changed", async () => {
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });
      fakeDb.select = sequencedSelect([[PRODUCT], [{ id: "old-draft" }], [{ status: "published", externalId: "base-1" }]]) as never;
      await handler();
      expect(enqueueMock).toHaveBeenCalledWith("ebay_sync", { type: "ebay_update", tenantId: "tenant-a", productId: "product-1" }, "tenant-a:ebay-update:product-1:hash-1");
    });

    it("never puts a listing that ended back on eBay by itself, even with auto-publish on", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });
      fakeDb.select = sequencedSelect([[PRODUCT], [{ id: "old-draft" }], [{ status: "delisted", externalId: null }]]) as never;
      await handler();
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "ai_listing_generated" }));
      expect(tryReserveAutoPublishSlotMock).not.toHaveBeenCalled();
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it("waits for the seller where they were asked to look first, and goes on by itself where only a fact was missing", async () => {
      const { CHANGED_AFTER_APPROVAL, EBAY_ACCOUNT_SWITCH_NOTE } = await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db");
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });
      const again = async (row: Record<string, unknown>) => {
        enqueueMock.mockClear();
        fakeDb.select = sequencedSelect([[PRODUCT], [{ id: "old-draft" }], [{ externalId: null, ...row }], [PRODUCT]]) as never;
        await handler();
        return enqueueMock.mock.calls.length;
      };
      expect(await again({ status: "error", lastError: "eBay refused it" })).toBe(0);
      expect(await again({ status: "pending_approval", lastError: EBAY_ACCOUNT_SWITCH_NOTE })).toBe(0);
      expect(await again({ status: "pending_approval", lastError: CHANGED_AFTER_APPROVAL })).toBe(0);
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ action: "ebay_auto_publish_held", after: expect.objectContaining({ reasons: ["confirm_first"] }) }),
      );
      expect(await again({ status: "pending_approval", lastError: null })).toBe(1);
      expect(await again({ status: "pending_approval", lastError: "必須項目が足りません" })).toBe(1);
    });

    it("holds a product whose description is about another one", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });
      fakeDb = createFakeDb({ ...PRODUCT, title: "ストリートファイター", descriptionJa: "SEKIRO ps4\n【商品の状態】目立った傷や汚れなし" });
      await handler();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ after: expect.objectContaining({ reasons: ["other_product_in_description"] }) }),
      );
    });

    it("keeps the merchant's own English through a regeneration until the Japanese it was written for changes", async () => {
      const { japaneseBasis } = await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db");
      const human = { titleEn: "Merchant Title", basisJa: japaneseBasis({ title: PRODUCT.title, descriptionJa: PRODUCT.descriptionJa }) };
      buildRuleDraftMock.mockResolvedValue({ ok: true, listing: RULE_LISTING });
      const insertValuesMock = vi.fn((_v: Record<string, unknown>) => ({ onConflictDoNothing: async () => undefined }));
      fakeDb.insert = vi.fn(() => ({ values: insertValuesMock })) as never;

      // Only the price changed on BASE: the merchant's title stays, the rest is regenerated.
      fakeDb.select = sequencedSelect([[PRODUCT], [{ id: "old-draft", human }], [{ status: "published", externalId: "base-1" }]]) as never;
      await handler();
      expect(insertValuesMock.mock.calls[0]![0]).toMatchObject({
        titleEn: "Merchant Title",
        descriptionHtmlEn: RULE_LISTING.descriptionHtmlEn,
        humanCorrectedFields: human,
      });

      // The Japanese title changed: the English is written again from it.
      insertValuesMock.mockClear();
      claimJobsMock.mockResolvedValueOnce([job("tenant-a", "product-1", "job-2")]);
      fakeDb.select = sequencedSelect([[{ ...PRODUCT, title: "New title" }], [{ id: "old-draft", human }], [{ status: "published", externalId: "base-1" }]]) as never;
      await handler();
      expect(insertValuesMock.mock.calls[0]![0]).toMatchObject({ titleEn: RULE_LISTING.titleEn, humanCorrectedFields: null });
    });

    describe("what the seller decided on the draft that is written again", () => {
      const listing = { ...RULE_LISTING, descriptionHtmlEn: "<ul><li>Condition: Used - Very Good (minor signs of age)</li></ul>" };
      /** The draft saved for a product whose text on BASE changed, after `previous`. */
      async function redraft(previous: Record<string, unknown>, product: Record<string, unknown> = {}, written: Record<string, unknown> = {}) {
        buildRuleDraftMock.mockResolvedValue({ ok: true, listing: { ...listing, ...written } });
        const values = vi.fn((_v: Record<string, unknown>) => ({ onConflictDoNothing: async () => undefined }));
        fakeDb.insert = vi.fn(() => ({ values })) as never;
        fakeDb.select = sequencedSelect([[{ ...PRODUCT, ...product }], [{ id: "old-draft", human: null, ...previous }], [{ status: "pending_approval", externalId: null, lastError: null }]]) as never;
        await handler();
        return values.mock.calls[0]![0];
      }

      it("keeps the price typed, moved with BASE's", async () => {
        const typed = { priceUsdCents: 11000, priceSetBy: "merchant", priceJpy: 3000 };
        expect(await redraft(typed)).toMatchObject({ suggestedPriceUsd: 11000, priceSetBy: "merchant", sourcePriceJpy: 3000 });
        claimJobsMock.mockResolvedValueOnce([job("tenant-a", "product-1", "job-2")]);
        expect(await redraft(typed, { priceJpy: 6000 })).toMatchObject({ suggestedPriceUsd: 22000, priceSetBy: "merchant", sourcePriceJpy: 6000 });
      });

      it("does not take a price nobody typed for the seller's", async () => {
        expect(await redraft({ priceUsdCents: 11000, priceSetBy: null, priceJpy: 3000 })).toMatchObject({ suggestedPriceUsd: null, priceSetBy: null });
      });

      it("keeps the condition chosen, in the text too, and the note", async () => {
        const saved = await redraft({ human: { condition: { chosen: "USED_GOOD", instead: "USED_VERY_GOOD" } }, notes: "箱あり" });
        expect(saved).toMatchObject({ condition: "USED_GOOD", internalNotes: "箱あり", humanCorrectedFields: { condition: { chosen: "USED_GOOD", instead: "USED_VERY_GOOD" } } });
        expect(saved.descriptionHtmlEn).toContain("Used - Good (visible");
      });

      it("takes the new condition once BASE states another one", async () => {
        const saved = await redraft({ human: { condition: { chosen: "USED_GOOD", instead: "USED_VERY_GOOD" } } }, {}, { condition: "NEW" });
        expect(saved).toMatchObject({ condition: "NEW", humanCorrectedFields: null });
      });
    });

    it("retries an eBay outage instead of parking the product", async () => {
      buildRuleDraftMock.mockRejectedValue(new Error("eBay taxonomy 503"));
      const result = await handler();
      expect(result).toMatchObject({ processed: 0, failed: 1 });
      expect(failJobMock).toHaveBeenCalledWith(fakeDb, "job-1", "eBay taxonomy 503");
      expect(upsertListingHoldMock).not.toHaveBeenCalled();
    });
  });

  it("uses the tenant's own plan for the admission", async () => {
    getTenantBillingStatusMock.mockResolvedValue({ plan: "free", status: "active", stripeCustomerId: null });
    await handler();
    expect(admitAiProcessingMock).toHaveBeenCalledWith(fakeDb, "tenant-a", expect.objectContaining({ plan: "free" }), process.env);
  });

  it("inserts one pending_approval channel_listings row per other implemented channel, not just eBay", async () => {
    const insertValuesMock = vi.fn(() => ({ onConflictDoNothing: async () => undefined }));
    fakeDb.insert = vi.fn(() => ({ values: insertValuesMock }));

    await handler();

    // otherChannels("base") against today's real IMPLEMENTED_CHANNELS (["base", "ebay"]) --
    // this is the test that would catch a regression back to a single hardcoded
    // `channel: "ebay"` insert once a real 3rd channel is added to that registry.
    expect(insertValuesMock).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "ebay", status: "pending_approval", productId: "product-1" }),
    );
    expect(insertValuesMock).not.toHaveBeenCalledWith(expect.objectContaining({ channel: "base" }));
  });

  it("drafts a product listed from this app on eBay alone for eBay itself, never for BASE", async () => {
    fakeDb = createFakeDb({ ...PRODUCT, sourceChannel: "ebay", sku: "app-NL0123456789ABCDEF" });
    const insertValuesMock = vi.fn(() => ({ onConflictDoNothing: async () => undefined }));
    fakeDb.insert = vi.fn(() => ({ values: insertValuesMock }));

    await handler();

    expect(insertValuesMock).toHaveBeenCalledWith(expect.objectContaining({ channel: "ebay", status: "pending_approval", productId: "product-1" }));
    expect(insertValuesMock).not.toHaveBeenCalledWith(expect.objectContaining({ channel: "base" }));
    expect(insertValuesMock).not.toHaveBeenCalledWith(expect.objectContaining({ channel: "shopify" }));
  });

  it("still generates when the reservation succeeds (just under the plan's limits)", async () => {
    await handler();

    expect(generateEbayListingMock).toHaveBeenCalledTimes(1);
  });

  it("releases the reservation and records a retryable sync error when generation fails after a successful reservation", async () => {
    generateEbayListingMock.mockRejectedValueOnce(new Error("model provider timed out"));

    const result = await handler();

    expect(admitAiProcessingMock).toHaveBeenCalledTimes(1);
    expect(releaseAiProcessingMock).toHaveBeenCalledWith(fakeDb, RESERVATION);
    expect(settleAiCallsMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ tenantId: "tenant-a", errorCode: "ai_generate_failed" }),
    );
    // A genuine failure (not a quota block) should be retried.
    expect(failJobMock).toHaveBeenCalledWith(fakeDb, "job-1", "model provider timed out");
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ processed: 0, failed: 1 });
  });

  describe("auto-publish (V14)", () => {
    // What the guardrail really returns for an unbranded product whose condition the
    // merchant stated: authenticity can never be confirmed, so needsHumanReview is true.
    const cleanDraft = {
      titleEn: "Cotton T-Shirt",
      descriptionHtmlEn: "<p>Used cotton t-shirt.</p>",
      categoryCandidates: [{ ebayCategoryId: "15687", label: "T-Shirts" }],
      itemSpecifics: { Brand: null },
      condition: "USED_GOOD",
      seoKeywords: [],
      suggestedPriceUsd: 20,
      confidenceFlags: { brand: "unknown", material: "unknown", size: "unknown", authenticity: "uncertain", condition: "confirmed" },
      needsHumanReview: true,
      reviewNotes: [],
    };

    it("V15: holds an automatic listing until its price is proven profitable", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      generateEbayListingMock.mockResolvedValue(cleanDraft);
      getProfitPolicyMock.mockResolvedValue(null);
      await handler();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ action: "ebay_auto_publish_held", after: { reasons: ["profit_policy_missing"] } }),
      );

      enqueueMock.mockClear();
      getProfitPolicyMock.mockResolvedValue(PROFIT_POLICY);
      loadGuardProductMock.mockResolvedValue({ priceJpy: 3000, costJpy: null, intlShipping: null, domesticShippingJpy: null });
      await handler();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ action: "ebay_auto_publish_held", after: { reasons: ["shipping_unknown", "cost_unknown"] } }),
      );
    });

    it("does nothing (no publish, no audit noise) while the merchant hasn't opted in", async () => {
      generateEbayListingMock.mockResolvedValue(cleanDraft);
      await handler();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actor: "system:auto-publish" }));
    });

    it("enqueues the eBay publish for a draft inside the pre-approved conditions", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      generateEbayListingMock.mockResolvedValue(cleanDraft);
      await handler();
      // The plan's limit (standard: 1,500 managed products), not the policy's own maxPerDay (50).
      expect(tryReserveAutoPublishSlotMock).toHaveBeenCalledWith(fakeDb, "tenant-a", 1500);
      expect(enqueueMock).toHaveBeenCalledWith("ebay_sync", { type: "ebay_publish", tenantId: "tenant-a", productId: "product-1", auto: true, approvedContent: "approved-1" }, "tenant-a:ebay-publish:product-1");
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ actor: "system:auto-publish", action: "ebay_listing_publish_approved", after: expect.objectContaining({ auto: true }) }),
      );
    });

    it("does not go ahead of the time the seller chose, even with auto-publish on", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      for (const reservation of ["kept", "dropped"]) {
        settleScheduledPublishMock.mockResolvedValueOnce(reservation);
        generateEbayListingMock.mockResolvedValue(cleanDraft);
        expect(await handler()).toMatchObject({ processed: 1, failed: 0 });
      }
      expect(tryReserveAutoPublishSlotMock).not.toHaveBeenCalled();
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it("waits for approval when the seller asked to read the text first, even with auto-publish on", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      const asked = job("tenant-a", "product-1");
      claimJobsMock.mockResolvedValue([{ ...asked, payload: { ...asked.payload, retry: "review:2026-12-26T01", reviewFirst: true } }]);
      for (const byRules of [false, true]) {
        generateEbayListingMock.mockResolvedValue(cleanDraft);
        if (byRules) buildRuleDraftMock.mockResolvedValue({ ok: true, listing: cleanDraft });
        expect(await handler()).toMatchObject({ processed: 1, failed: 0 });
      }
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ action: "ai_listing_generated" }));
      expect(tryReserveAutoPublishSlotMock).not.toHaveBeenCalled();
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it("holds and records the reasons when the AI inferred a fact", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      generateEbayListingMock.mockResolvedValue({ ...cleanDraft, itemSpecifics: { Brand: null, Size: "L" }, confidenceFlags: { ...cleanDraft.confidenceFlags, size: "uncertain" } });
      await handler();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({ action: "ebay_auto_publish_held", after: expect.objectContaining({ reasons: ["unverified_size"] }) }),
      );
    });

    it("holds once the plan's limit is used up", async () => {
      getAutoPublishPolicyMock.mockResolvedValue(ON_POLICY);
      tryReserveAutoPublishSlotMock.mockResolvedValue(false);
      generateEbayListingMock.mockResolvedValue(cleanDraft);
      await handler();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(recordAuditLogMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ after: expect.objectContaining({ reasons: ["plan_limit_reached"], limit: 1500 }) }));
    });

    it("never fails or regenerates the draft when the auto-publish step itself errors", async () => {
      getAutoPublishPolicyMock.mockRejectedValue(new Error("db blip"));
      generateEbayListingMock.mockResolvedValue(cleanDraft);
      const result = await handler();
      expect(result).toMatchObject({ processed: 1, failed: 0 });
      expect(releaseAiProcessingMock).not.toHaveBeenCalled();
      expect(recordSyncErrorMock).toHaveBeenCalledWith(fakeDb, expect.objectContaining({ errorCode: "auto_publish_failed" }));
    });
  });
});
