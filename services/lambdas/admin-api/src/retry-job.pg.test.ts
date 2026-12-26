import { createDbClient, insertSyncJob, jobs, markSyncJobCompleted, markSyncJobFailed, syncJobs, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
const { retryFailedSyncJob } = await import("./retry-job.js");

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
});
