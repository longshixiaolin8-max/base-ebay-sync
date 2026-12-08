import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { claimPendingJobs, completeJob, countJobs, deferJob, deferTenantJobs, enqueueJob, failJob, redriveDeadJobs } from "./jobs.js";
import { sql } from "drizzle-orm";

/**
 * Real-Postgres integration tests, not a fake DB -- claimPendingJobs/failJob are raw SQL
 * (`FOR UPDATE SKIP LOCKED`, a CASE-driven backoff/dead transition) specifically because
 * that locking behavior isn't meaningfully testable against a mock query-builder stand-in.
 * Skipped entirely when DATABASE_URL isn't set (e.g. a contributor's machine without a local
 * Postgres) -- CI always sets it (see .github/workflows/ci.yml's postgres service).
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("jobs (real Postgres)", () => {
  let db: Database;

  beforeEach(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await db.execute(sql`DELETE FROM jobs`);
  });

  afterAll(async () => {
    if (db) await db.execute(sql`DELETE FROM jobs`);
  });

  it("enqueues and claims a job, moving it to processing", async () => {
    await enqueueJob(db, "ai_generate", { tenantId: "t1", productId: "p1" });

    const claimed = await claimPendingJobs<{ tenantId: string; productId: string }>(db, "ai_generate", 10);

    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.payload).toEqual({ tenantId: "t1", productId: "p1" });
    expect(claimed[0]!.attempts).toBe(0);
    expect(claimed[0]!.maxAttempts).toBe(5);

    const [row] = await db.execute<{ status: string }>(sql`SELECT status FROM jobs WHERE id = ${claimed[0]!.id}`);
    expect(row!.status).toBe("processing");
  });

  it("never claims the same job twice (concurrent claimants split the work)", async () => {
    for (let i = 0; i < 5; i++) {
      await enqueueJob(db, "ebay_sync", { i });
    }

    const [batchA, batchB] = await Promise.all([
      claimPendingJobs(db, "ebay_sync", 10),
      claimPendingJobs(db, "ebay_sync", 10),
    ]);

    const allIds = [...batchA, ...batchB].map((j) => j.id);
    expect(new Set(allIds).size).toBe(5); // no id appears in both batches
    expect(allIds).toHaveLength(5);
  });

  it("does not claim a job that isn't available yet", async () => {
    await db.execute(sql`
      INSERT INTO jobs (type, payload, available_at) VALUES ('ebay_sync', '{}', now() + interval '1 hour')
    `);

    const claimed = await claimPendingJobs(db, "ebay_sync", 10);
    expect(claimed).toHaveLength(0);
  });

  it("completeJob marks a job completed", async () => {
    await enqueueJob(db, "shopify_sync", { x: 1 });
    const [job] = await claimPendingJobs(db, "shopify_sync", 1);

    await completeJob(db, job!.id);

    const [row] = await db.execute<{ status: string }>(sql`SELECT status FROM jobs WHERE id = ${job!.id}`);
    expect(row!.status).toBe("completed");
  });

  it("failJob retries with backoff until maxAttempts, then goes dead", async () => {
    await db.execute(sql`INSERT INTO jobs (type, payload, max_attempts) VALUES ('inventory_sync', '{}', 2)`);
    const [job] = await claimPendingJobs(db, "inventory_sync", 1);

    await failJob(db, job!.id, "first failure", 0);
    let [row] = await db.execute<{ status: string; attempts: number }>(
      sql`SELECT status, attempts FROM jobs WHERE id = ${job!.id}`,
    );
    expect(row!.status).toBe("pending");
    expect(row!.attempts).toBe(1);

    const [reclaimed] = await claimPendingJobs(db, "inventory_sync", 1);
    expect(reclaimed!.id).toBe(job!.id);

    await failJob(db, job!.id, "second failure", 0);
    [row] = await db.execute<{ status: string; attempts: number }>(sql`SELECT status, attempts FROM jobs WHERE id = ${job!.id}`);
    expect(row!.status).toBe("dead");
    expect(row!.attempts).toBe(2);
  });

  it("countJobs counts by type and status", async () => {
    await enqueueJob(db, "ai_generate", { a: 1 });
    await enqueueJob(db, "ai_generate", { a: 2 });
    await enqueueJob(db, "ebay_sync", { b: 1 });

    expect(await countJobs(db, "ai_generate", "pending")).toBe(2);
    expect(await countJobs(db, "ebay_sync", "pending")).toBe(1);
    expect(await countJobs(db, "ai_generate", "dead")).toBe(0);
  });

  it("redriveDeadJobs resets dead jobs back to pending, honoring isRetryable", async () => {
    const retryableId = randomUUID();
    const notRetryableId = randomUUID();
    await db.execute(sql`
      INSERT INTO jobs (id, type, payload, status, attempts, max_attempts)
      VALUES
        (${retryableId}, 'ebay_sync', '{"ok":true}', 'dead', 5, 5),
        (${notRetryableId}, 'ebay_sync', '{"ok":false}', 'dead', 5, 5)
    `);

    const result = await redriveDeadJobs<{ ok: boolean }>(db, "ebay_sync", async (payload) => payload.ok);

    expect(result).toEqual({ redriven: 1, skipped: 1 });
    const [retried] = await db.execute<{ status: string; attempts: number }>(sql`SELECT status, attempts FROM jobs WHERE id = ${retryableId}`);
    expect(retried).toEqual({ status: "pending", attempts: 0 });
    const [untouched] = await db.execute<{ status: string }>(sql`SELECT status FROM jobs WHERE id = ${notRetryableId}`);
    expect(untouched!.status).toBe("dead");
  });

  it("defers a claimed job until a set time without spending an attempt", async () => {
    await enqueueJob(db, "ai_generate", { p: 1 });
    const [job] = await claimPendingJobs(db, "ai_generate", 1);
    const until = new Date(Date.now() + 3_600_000);
    await deferJob(db, job!.id, until, "ai daily_limit");

    expect(await claimPendingJobs(db, "ai_generate", 1)).toHaveLength(0); // not due yet
    const [row] = await db.execute<{ status: string; attempts: number; available_at: string }>(
      sql`SELECT status, attempts, available_at FROM jobs WHERE id = ${job!.id}`,
    );
    expect(row!.status).toBe("pending");
    expect(row!.attempts).toBe(0);
    expect(new Date(row!.available_at).getTime()).toBe(until.getTime());
  });

  it("defers one tenant's whole waiting backlog of a job type, and nobody else's", async () => {
    for (let i = 0; i < 5; i++) await enqueueJob(db, "ai_generate", { tenantId: "t1", productId: `p${i}` });
    await enqueueJob(db, "ai_generate", { tenantId: "t2", productId: "other" });
    await enqueueJob(db, "ebay_sync", { tenantId: "t1", productId: "p0" });
    const until = new Date(Date.now() + 3_600_000);

    expect(await deferTenantJobs(db, "ai_generate", "t1", until, "ai daily_limit")).toBe(5);
    expect(await deferTenantJobs(db, "ai_generate", "t1", until, "ai daily_limit")).toBe(0); // already deferred

    const claimable = await claimPendingJobs<{ tenantId: string }>(db, "ai_generate", 10);
    expect(claimable.map((j) => j.payload.tenantId)).toEqual(["t2"]);
    expect(await claimPendingJobs(db, "ebay_sync", 10)).toHaveLength(1);
  });
});
