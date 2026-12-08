import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IdempotencyStore } from "@ai-ec/core";

const generateEbayListingMock = vi.fn();
vi.mock("@ai-ec/ai", () => ({
  createAIModelClient: vi.fn(() => ({})),
  generateEbayListing: (...args: unknown[]) => generateEbayListingMock(...args),
  meterModelClient: (client: unknown) => ({ client, calls: [{ model: "gemini-2.5-flash", usage: { inputTokens: 2500, outputTokens: 1200 } }] }),
}));

const getTenantBillingStatusMock = vi.fn().mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
const RESERVATION = { tenantId: "tenant-a", reservedAt: new Date(), reservedMilliJpy: 3600 };
const admitAiProcessingMock = vi.fn().mockResolvedValue({ ok: true, reservation: RESERVATION });
const releaseAiProcessingMock = vi.fn().mockResolvedValue(undefined);
const settleAiCallsMock = vi.fn().mockResolvedValue(600);
const deferJobMock = vi.fn().mockResolvedValue(undefined);
vi.mock("@ai-ec/db", () => ({
  nextAiAdmissionTime: (reason: string) => new Date(reason === "daily_limit" ? "2026-12-08T15:00:00Z" : "2027-01-01T00:00:00Z"),
  aiListingDraft: {},
  channelListings: { productId: "productId", channel: "channel" },
  productMaster: { id: "id" },
  getTenantBillingStatus: (...args: unknown[]) => getTenantBillingStatusMock(...args),
}));

const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const recordSyncErrorMock = vi.fn().mockResolvedValue(undefined);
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

vi.mock("@ai-ec/lambda-shared", () => ({
  getDb: vi.fn(() => fakeDb),
  getIdempotencyStore: vi.fn(() => fakeIdempotencyStore()),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  recordSyncError: (...args: unknown[]) => recordSyncErrorMock(...args),
  claimJobs: (...args: unknown[]) => claimJobsMock(...args),
  completeJob: (...args: unknown[]) => completeJobMock(...args),
  failJob: (...args: unknown[]) => failJobMock(...args),
  deferJob: (...args: unknown[]) => deferJobMock(...args),
  admitAiProcessing: (...args: unknown[]) => admitAiProcessingMock(...args),
  releaseAiProcessing: (...args: unknown[]) => releaseAiProcessingMock(...args),
  settleAiCalls: (...args: unknown[]) => settleAiCallsMock(...args),
  aiRefusalMessage: (reason: string) => `refused: ${reason}`,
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

function createFakeDb() {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [PRODUCT],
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
    recordAuditLogMock.mockClear();
    recordSyncErrorMock.mockClear();
    claimJobsMock.mockReset().mockResolvedValue([job("tenant-a", "product-1")]);
    completeJobMock.mockClear();
    failJobMock.mockClear();
  });

  it("reserves quota before generating, settles the measured cost and never releases it on success", async () => {
    const result = await handler();

    expect(admitAiProcessingMock).toHaveBeenCalledWith(fakeDb, "tenant-a", "standard", process.env);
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
    expect(result).toEqual({ processed: 1, failed: 0 });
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
      expect.objectContaining({ tenantId: "tenant-a", errorCode: "ai_quota_exceeded", payload: expect.objectContaining({ reason, resumeAt }) }),
    );
    expect(deferJobMock).toHaveBeenCalledWith(fakeDb, "job-1", new Date(resumeAt), `ai ${reason}`);
    expect(completeJobMock).not.toHaveBeenCalled();
    expect(failJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 0, failed: 0 });
  });

  it("uses the tenant's own plan for the admission", async () => {
    getTenantBillingStatusMock.mockResolvedValue({ plan: "free", status: "active", stripeCustomerId: null });
    await handler();
    expect(admitAiProcessingMock).toHaveBeenCalledWith(fakeDb, "tenant-a", "free", process.env);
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
    expect(result).toEqual({ processed: 0, failed: 1 });
  });
});
