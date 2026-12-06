import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IdempotencyStore } from "@ai-ec/core";

const generateEbayListingMock = vi.fn();
vi.mock("@ai-ec/ai", () => ({
  createAIModelClient: vi.fn(() => ({})),
  generateEbayListing: (...args: unknown[]) => generateEbayListingMock(...args),
}));

const getTenantBillingStatusMock = vi.fn().mockResolvedValue({ plan: "standard", status: "active", stripeCustomerId: null });
const tryReserveMonthlyAiGenerationMock = vi.fn().mockResolvedValue(true);
const releaseMonthlyAiGenerationReservationMock = vi.fn().mockResolvedValue(undefined);
vi.mock("@ai-ec/db", () => ({
  aiListingDraft: {},
  channelListings: { productId: "productId", channel: "channel" },
  productMaster: { id: "id" },
  getTenantBillingStatus: (...args: unknown[]) => getTenantBillingStatusMock(...args),
  tryReserveMonthlyAiGeneration: (...args: unknown[]) => tryReserveMonthlyAiGenerationMock(...args),
  releaseMonthlyAiGenerationReservation: (...args: unknown[]) => releaseMonthlyAiGenerationReservationMock(...args),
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
    tryReserveMonthlyAiGenerationMock.mockClear().mockResolvedValue(true);
    releaseMonthlyAiGenerationReservationMock.mockClear();
    recordAuditLogMock.mockClear();
    recordSyncErrorMock.mockClear();
    claimJobsMock.mockReset().mockResolvedValue([job("tenant-a", "product-1")]);
    completeJobMock.mockClear();
    failJobMock.mockClear();
  });

  it("reserves quota before generating and never releases it on success", async () => {
    const result = await handler();

    expect(tryReserveMonthlyAiGenerationMock).toHaveBeenCalledWith(fakeDb, "tenant-a", 100);
    expect(generateEbayListingMock).toHaveBeenCalledTimes(1);
    expect(releaseMonthlyAiGenerationReservationMock).not.toHaveBeenCalled();
    expect(completeJobMock).toHaveBeenCalledWith(fakeDb, "job-1");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 1, failed: 0 });
  });

  it("skips generation and acknowledges (never retries) once the tenant is at its plan's monthly AI limit", async () => {
    tryReserveMonthlyAiGenerationMock.mockResolvedValue(false);

    const result = await handler();

    expect(generateEbayListingMock).not.toHaveBeenCalled();
    expect(recordSyncErrorMock).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ tenantId: "tenant-a", errorCode: "ai_quota_exceeded" }),
    );
    // Not retryable until next month -- acknowledged (completeJob), never failJob'd for retry.
    expect(completeJobMock).toHaveBeenCalledWith(fakeDb, "job-1");
    expect(failJobMock).not.toHaveBeenCalled();
    expect(result).toEqual({ processed: 0, failed: 0 });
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

  it("still generates when the reservation succeeds (just under the plan's monthly AI limit)", async () => {
    tryReserveMonthlyAiGenerationMock.mockResolvedValue(true);

    await handler();

    expect(generateEbayListingMock).toHaveBeenCalledTimes(1);
  });

  it("releases the reservation and records a retryable sync error when generation fails after a successful reservation", async () => {
    generateEbayListingMock.mockRejectedValueOnce(new Error("model provider timed out"));

    const result = await handler();

    expect(tryReserveMonthlyAiGenerationMock).toHaveBeenCalledTimes(1);
    expect(releaseMonthlyAiGenerationReservationMock).toHaveBeenCalledWith(fakeDb, "tenant-a");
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
