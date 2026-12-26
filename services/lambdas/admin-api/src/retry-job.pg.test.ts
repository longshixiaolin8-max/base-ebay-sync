import { createDbClient, insertSyncJob, jobs, listSyncErrors, syncErrors, markSyncJobCompleted, markSyncJobFailed, syncJobs, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const DATABASE_URL = process.env.DATABASE_URL;
const PRODUCT = "00000000-0000-4000-8000-000000000001";
let db: Database;
vi.mock("@ai-ec/lambda-shared", async () => {
  const { enqueueJob } = await vi.importActual<typeof import("@ai-ec/db")>("@ai-ec/db");
  return {
    getQueueUrls: () => ({ aiGenerate: "ai_generate", ebaySync: "ebay_sync", shopifySync: "shopify_sync", inventorySync: "inventory_sync" }),
    enqueue: (type: string, payload: unknown) => enqueueJob(db, type, payload),
  };
});
const { retryFailedSyncJob, retrySyncError } = await import("./retry-job.js");

describe.skipIf(!DATABASE_URL)("「もう一度試す」 on recorded work (real Postgres)", () => {
  let tenantId: string;
  let otherTenantId: string;
  const queued = async () => (await db.select().from(jobs).where(sql`${jobs.payload}->>'tenantId' IN (${tenantId}, ${otherTenantId})`)).map((j) => ({ type: j.type, payload: j.payload }));
  const record = async (type: string, payload: Record<string, unknown>) => {
    const job = await insertSyncJob(db, { tenantId, type, idempotencyKey: `${type}:${Math.random()}`, productId: PRODUCT, payload });
    await markSyncJobFailed(db, job.id, 0);
    return job;
  };
  const statusOf = async (id: string) => (await db.select().from(syncJobs).where(eq(syncJobs.id, id)))[0]!.status;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const tenant = async () => (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('retry-job-test') RETURNING id`))[0]!.id;
    [tenantId, otherTenantId] = [await tenant(), await tenant()];
  });
  afterAll(async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId})`);
    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
    await db.execute(sql`DELETE FROM sync_jobs WHERE tenant_id IN (${tenantId}, ${otherTenantId})`);
    await db.execute(sql`DELETE FROM tenants WHERE id IN (${tenantId}, ${otherTenantId})`);
  });

  it("queues a stock notice with the number of its record, and shows it as waiting", async () => {
    const job = await record("channel_inventory_push", { soldChannel: "base", otherChannel: "ebay", soldOut: true });
    await retryFailedSyncJob(db, tenantId, job);
    expect(await queued()).toEqual([{ type: "inventory_sync", payload: { type: "channel_inventory_push", tenantId, productId: PRODUCT, jobId: job.id, soldChannel: "base", otherChannel: "ebay", soldOut: true } }]);
    expect(await statusOf(job.id)).toBe("pending");
  });

  it("leaves work alone that finished meanwhile, or belongs to another shop", async () => {
    const done = await record("ebay_update", {});
    await markSyncJobCompleted(db, done.id);
    await retryFailedSyncJob(db, tenantId, done);
    expect(await statusOf(done.id)).toBe("completed");
    const failed = await record("ebay_update", {});
    await retryFailedSyncJob(db, otherTenantId, failed);
    expect(await statusOf(failed.id)).toBe("failed");
  });

  describe("on an error with no job of its own", () => {
    const error = async (errorCode: string, over: { productId?: string | null; resolved?: boolean } = {}) =>
      (await db.insert(syncErrors).values({ tenantId, channel: "ebay", productId: PRODUCT, errorCode, errorMessage: "x", payload: { jobId: "queued" }, ...over }).returning())[0]!.id;
    beforeEach(async () => {
      await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' IN (${tenantId}, ${otherTenantId})`);
      await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id = ${tenantId}`);
    });

    it("drafts the product again as a new evaluation, and closes the entry once", async () => {
      await error("ai_generate_failed");
      const id = await error("ai_generate_failed");
      expect(await listSyncErrors(db, tenantId, { resolved: false })).toMatchObject([{ id, times: 2, canRetry: true }]);
      expect(await retrySyncError(db, tenantId, id)).toBe("queued");
      expect(await queued()).toEqual([{ type: "ai_generate", payload: { type: "ai_generate", tenantId, productId: PRODUCT, retry: expect.stringMatching(/^2/) } }]);
      expect(await listSyncErrors(db, tenantId, { resolved: false })).toEqual([]);
      // Pressed twice, or from a screen left open: the AI is not used again.
      expect(await retrySyncError(db, tenantId, id)).toBe("error_already_resolved");
      expect(await queued()).toHaveLength(1);
    });

    it("sends a live listing's contents again", async () => {
      expect(await retrySyncError(db, tenantId, await error("ebay_update_failed"))).toBe("queued");
      expect(await queued()).toEqual([{ type: "ebay_sync", payload: { type: "ebay_update", tenantId, productId: PRODUCT } }]);
    });

    it("never lists a product on eBay for the first time, nor touches another shop's error", async () => {
      const publish = await error("ebay_publish_failed");
      expect(await retrySyncError(db, tenantId, publish)).toBe("error_has_no_retryable_job");
      expect(await retrySyncError(db, tenantId, await error("ai_generate_failed", { productId: null }))).toBe("error_has_no_retryable_job");
      expect(await retrySyncError(db, otherTenantId, await error("ebay_update_failed"))).toBe("not_found");
      expect(await queued()).toEqual([]);
      const open = await listSyncErrors(db, tenantId, { resolved: false });
      expect(Object.fromEntries(open.map((e) => [`${e.errorCode}:${e.productId !== null}`, e.canRetry]))).toEqual({
        "ebay_publish_failed:true": false,
        "ai_generate_failed:false": false,
        "ebay_update_failed:true": true,
      });
    });
  });
});
