import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import {
  claimPendingJobs,
  completeJob,
  countJobs,
  deferJob,
  deferTenantJobs,
  enqueueJob,
  failJob,
  jobWorkSignals,
  pruneCompletedJobs,
  reclaimStaleJobs,
  redriveDeadJobs,
} from "./jobs.js";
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
    await db.execute(sql`DELETE FROM job_scheduler_state`);
  });

  afterAll(async () => {
    if (db) {
      await db.execute(sql`DELETE FROM jobs`);
      await db.execute(sql`DELETE FROM job_scheduler_state`);
      if (createdTenants.length > 0) {
        await db.execute(sql`DELETE FROM tenants WHERE id IN (${sql.join(createdTenants.map((id) => sql`${id}::uuid`), sql`, `)})`);
      }
    }
  });

  const createdTenants: string[] = [];
  async function tenant(plan: string): Promise<string> {
    const id = randomUUID();
    await db.execute(sql`INSERT INTO tenants (id, name, plan) VALUES (${id}::uuid, ${`fair-${plan}`}, ${plan})`);
    createdTenants.push(id);
    return id;
  }
  /** Enqueues n jobs for a tenant, each 1s older than the next, starting `ageSeconds` ago. */
  async function backlog(type: string, tenantId: string, n: number, ageSeconds: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      await db.execute(sql`
        INSERT INTO jobs (type, payload, available_at)
        VALUES (${type}, ${JSON.stringify({ tenantId, i })}::jsonb, now() - make_interval(secs => ${ageSeconds - i}))
      `);
    }
  }
  async function claimTenants(type: string, limit: number): Promise<string[]> {
    const claimed = await claimPendingJobs<{ tenantId: string }>(db, type, limit);
    for (const job of claimed) await completeJob(db, job.id);
    return claimed.map((j) => j.payload.tenantId);
  }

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

  describe("fair claim across tenants", () => {
    it("does not make a tenant wait behind another tenant's older backlog", async () => {
      const [big, small] = [await tenant("standard"), await tenant("standard")];
      await backlog("ai_generate", big, 50, 3600); // queued an hour ago
      await backlog("ai_generate", small, 3, 10); // queued just now

      const firstBatch = await claimTenants("ai_generate", 4);
      expect(firstBatch.filter((t) => t === small)).toHaveLength(2);
      expect(firstBatch.filter((t) => t === big)).toHaveLength(2);
    });

    it("alternates between tenants even when claiming one job at a time", async () => {
      const [a, b] = [await tenant("standard"), await tenant("standard")];
      await backlog("inventory_sync", a, 10, 3600);
      await backlog("inventory_sync", b, 10, 60);

      const order: string[] = [];
      for (let i = 0; i < 6; i++) order.push(...(await claimTenants("inventory_sync", 1)));
      expect(order).toEqual([a, b, a, b, a, b]);
    });

    it("shares in proportion to plan schedulingWeight (Business 4 : Standard 1) without starving Standard", async () => {
      const [business, standard] = [await tenant("business"), await tenant("standard")];
      await backlog("ebay_sync", business, 40, 3600);
      await backlog("ebay_sync", standard, 40, 3600);

      const claimed: string[] = [];
      for (let i = 0; i < 4; i++) claimed.push(...(await claimTenants("ebay_sync", 5)));
      expect(claimed.filter((t) => t === business)).toHaveLength(16);
      expect(claimed.filter((t) => t === standard)).toHaveLength(4);
    });

    it("lets a tenant that was quiet join at its fair share, not take over to catch up", async () => {
      const [busy, quiet] = [await tenant("standard"), await tenant("standard")];
      await backlog("ai_generate", busy, 60, 3600);
      for (let i = 0; i < 8; i++) await claimTenants("ai_generate", 5); // busy alone: 40 jobs of service
      await backlog("ai_generate", quiet, 20, 30);

      const next = await claimTenants("ai_generate", 6);
      expect(next.filter((t) => t === quiet)).toHaveLength(3);
      expect(next.filter((t) => t === busy)).toHaveLength(3);
    });

    it("keeps concurrent claims disjoint across tenants", async () => {
      const [a, b, c] = [await tenant("standard"), await tenant("pro"), await tenant("standard")];
      await backlog("ebay_sync", a, 7, 100);
      await backlog("ebay_sync", b, 7, 100);
      await backlog("ebay_sync", c, 7, 100);

      // Claims that overlap exactly may get fewer jobs than `limit` (candidates another
      // claim holds are skipped, not waited for), but never the same job, and nothing is lost.
      const ids: string[] = [];
      for (let round = 0; round < 10 && ids.length < 21; round++) {
        const batches = await Promise.all([1, 2, 3, 4].map(() => claimPendingJobs(db, "ebay_sync", 5)));
        ids.push(...batches.flat().map((j) => j.id));
      }
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(21);
    });

    it("reads tenants and their due jobs from the tenant index", async () => {
      const t = await tenant("standard");
      await backlog("ai_generate", t, 3, 100);
      // Another tenant's large backlog of the same type: the case the index exists for.
      await db.execute(sql`
        INSERT INTO jobs (type, payload, available_at)
        SELECT 'ai_generate', jsonb_build_object('tenantId', 'other-tenant', 'i', i), now() - interval '2 hours'
          FROM generate_series(1, 2000) i
      `);
      await db.execute(sql`ANALYZE jobs`);
      const plan = await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        const rows = await tx.execute<{ "QUERY PLAN": string }>(sql`
          EXPLAIN SELECT j.id FROM jobs j
           WHERE j.type = 'ai_generate' AND j.status = 'pending'
             AND coalesce(j.payload ->> 'tenantId', '') = ${t} AND j.available_at <= now()
           ORDER BY j.available_at, j.id LIMIT 5
        `);
        return Array.from(rows).map((r) => r["QUERY PLAN"]).join("\n");
      });
      expect(plan).toContain("jobs_type_status_tenant_available_at_idx");
    });
  });

  describe("abandoned processing jobs", () => {
    it("hands a job back after it sat in processing too long, counting the attempt", async () => {
      await enqueueJob(db, "ai_generate", { tenantId: "t1" });
      const [job] = await claimPendingJobs(db, "ai_generate", 1);
      expect(await claimPendingJobs(db, "ai_generate", 1)).toHaveLength(0); // still processing

      await db.execute(sql`UPDATE jobs SET updated_at = now() - interval '31 minutes' WHERE id = ${job!.id}`);
      const [again] = await claimPendingJobs(db, "ai_generate", 1);
      expect(again!.id).toBe(job!.id);
      expect(again!.attempts).toBe(1);
    });

    it("moves a job that keeps being abandoned to dead, and leaves recent ones alone", async () => {
      const stuck = randomUUID();
      const running = randomUUID();
      await db.execute(sql`
        INSERT INTO jobs (id, type, payload, status, attempts, max_attempts, updated_at) VALUES
          (${stuck}::uuid, 'ebay_sync', '{}', 'processing', 4, 5, now() - interval '2 hours'),
          (${running}::uuid, 'ebay_sync', '{}', 'processing', 0, 5, now() - interval '5 minutes')
      `);

      expect(await reclaimStaleJobs(db, "ebay_sync")).toBe(1);
      const rows = await db.execute<{ id: string; status: string; attempts: number }>(
        sql`SELECT id, status, attempts FROM jobs ORDER BY attempts DESC`,
      );
      expect(Array.from(rows)).toEqual([
        { id: stuck, status: "dead", attempts: 5 },
        { id: running, status: "processing", attempts: 0 },
      ]);
    });
  });

  describe("pruneCompletedJobs (work records only)", () => {
    it("deletes only jobs that finished more than 30 days ago, keeping every other status and recent ones", async () => {
      await db.execute(sql`
        INSERT INTO jobs (type, payload, status, updated_at) VALUES
          ('ebay_sync', '{"keep":"no"}', 'completed', now() - interval '31 days'),
          ('ai_generate', '{"keep":"no"}', 'completed', now() - interval '90 days'),
          ('ebay_sync', '{"keep":"recent"}', 'completed', now() - interval '29 days'),
          ('ebay_sync', '{"keep":"dead"}', 'dead', now() - interval '90 days'),
          ('inventory_sync', '{"keep":"pending"}', 'pending', now() - interval '90 days'),
          ('inventory_sync', '{"keep":"processing"}', 'processing', now() - interval '90 days')
      `);
      expect(await pruneCompletedJobs(db)).toBe(2);
      const left = await db.execute<{ keep: string }>(sql`SELECT payload ->> 'keep' AS keep FROM jobs ORDER BY 1`);
      expect(Array.from(left).map((r) => r.keep)).toEqual(["dead", "pending", "processing", "recent"]);
      expect(await pruneCompletedJobs(db)).toBe(0);
    });

    it("works through more than one batch", async () => {
      await db.execute(sql`
        INSERT INTO jobs (type, payload, status, updated_at)
        SELECT 'ebay_sync', '{}'::jsonb, 'completed', now() - interval '40 days' FROM generate_series(1, 5003)
      `);
      expect(await pruneCompletedJobs(db)).toBe(5003);
    });
  });

  describe("jobWorkSignals (the cron dispatcher's check)", () => {
    const TYPES = ["ai_generate", "ebay_sync", "inventory_sync", "shopify_sync"] as const;

    it("reports nothing to do for empty queues, and no types for no types", async () => {
      const signals = await jobWorkSignals(db, TYPES);
      for (const type of TYPES) expect(signals.get(type)).toEqual({ ready: false, dead: false });
      expect((await jobWorkSignals(db, [])).size).toBe(0);
    });

    it("is ready exactly when claimPendingJobs would act: a due pending job or a stale processing one", async () => {
      await db.execute(sql`
        INSERT INTO jobs (type, payload, status, available_at, updated_at) VALUES
          ('ai_generate', '{}', 'pending', now() - interval '1 second', now()),
          ('ebay_sync', '{}', 'pending', now() + interval '10 minutes', now()),
          ('inventory_sync', '{}', 'processing', now(), now() - interval '31 minutes'),
          ('shopify_sync', '{}', 'processing', now(), now() - interval '5 minutes'),
          ('shopify_sync', '{}', 'completed', now(), now()),
          ('ebay_sync', '{}', 'dead', now(), now())
      `);
      const signals = await jobWorkSignals(db, TYPES);
      expect(signals.get("ai_generate")).toEqual({ ready: true, dead: false });
      expect(signals.get("ebay_sync")).toEqual({ ready: false, dead: true }); // deferred, not due yet
      expect(signals.get("inventory_sync")).toEqual({ ready: true, dead: false }); // abandoned: reclaimable
      expect(signals.get("shopify_sync")).toEqual({ ready: false, dead: false }); // still being worked on

      // The same answer the workers themselves reach.
      expect(await claimPendingJobs(db, "ebay_sync", 5)).toHaveLength(0);
      expect(await claimPendingJobs(db, "shopify_sync", 5)).toHaveLength(0);
      expect(await claimPendingJobs(db, "ai_generate", 5)).toHaveLength(1);
      expect(await claimPendingJobs(db, "inventory_sync", 5)).toHaveLength(1);
    });
  });
});
