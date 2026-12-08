import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { jobs } from "./schema.js";

export interface Job<T = unknown> {
  id: string;
  type: string;
  payload: T;
  attempts: number;
  maxAttempts: number;
}

export async function enqueueJob(db: Database, type: string, payload: unknown): Promise<void> {
  await db.insert(jobs).values({ type, payload: payload as object });
}

/**
 * Atomically claims up to `limit` pending (or due-for-retry) jobs of this type, moving them
 * to 'processing' so a concurrent invocation can never claim the same row -- `FOR UPDATE
 * SKIP LOCKED` is what makes this safe without any extra application-level locking, the
 * standard Postgres pattern for a table-backed work queue.
 */
export async function claimPendingJobs<T = unknown>(db: Database, type: string, limit: number): Promise<Job<T>[]> {
  const rows = await db.execute<{ id: string; type: string; payload: T; attempts: number; maxAttempts: number }>(sql`
    UPDATE jobs SET status = 'processing', updated_at = now()
    WHERE id IN (
      SELECT id FROM jobs
      WHERE type = ${type} AND status = 'pending' AND available_at <= now()
      ORDER BY available_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, type, payload, attempts, max_attempts AS "maxAttempts"
  `);
  return Array.from(rows) as Job<T>[];
}

export async function completeJob(db: Database, jobId: string): Promise<void> {
  await db.update(jobs).set({ status: "completed", updatedAt: new Date() }).where(eq(jobs.id, jobId));
}

/**
 * Marks a job failed for this attempt. Once attempts reach maxAttempts, status becomes
 * 'dead' (this queue's DLQ equivalent) instead of being retried again; otherwise it goes
 * back to 'pending' with a fixed backoff delay before it's claimable again (SQS's own
 * visibility timeout was a fixed delay too, not an exponential one).
 */
export async function failJob(db: Database, jobId: string, errorMessage: string, backoffSeconds = 60): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET
      attempts = attempts + 1,
      last_error = ${errorMessage},
      status = CASE WHEN attempts + 1 >= max_attempts THEN 'dead' ELSE 'pending' END,
      available_at = CASE WHEN attempts + 1 >= max_attempts THEN available_at ELSE now() + make_interval(secs => ${backoffSeconds}) END,
      updated_at = now()
    WHERE id = ${jobId}
  `);
}

/**
 * Puts a claimed job back to wait until `until` without counting an attempt -- for work
 * that is fine but not allowed to run yet (a tenant's AI limit or budget is used up until
 * the next day or month, V12 §8 "待機させる"). It is never moved to 'dead' for this.
 */
export async function deferJob(db: Database, jobId: string, until: Date, reason: string): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET status = 'pending', available_at = ${until.toISOString()}::timestamptz, last_error = ${reason}, updated_at = now()
    WHERE id = ${jobId}
  `);
}

/**
 * Defers every other waiting job of this type for one tenant to `until` in one statement --
 * for a refusal that is about the tenant, not the job (its AI limit is used up until the next
 * JST day or month). Without this, each worker invocation would claim, refuse and defer the
 * next few of a large backlog: thousands of wasted claims and one sync_errors row each, every
 * day the backlog waits. Jobs already due later than `until` are left alone. Returns how many
 * jobs moved.
 */
export async function deferTenantJobs(db: Database, type: string, tenantId: string, until: Date, reason: string): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`
    UPDATE jobs SET available_at = ${until.toISOString()}::timestamptz, last_error = ${reason}, updated_at = now()
    WHERE type = ${type} AND status = 'pending' AND payload->>'tenantId' = ${tenantId}
      AND available_at < ${until.toISOString()}::timestamptz
    RETURNING id
  `);
  return rows.length;
}

export async function countJobs(db: Database, type: string, status: "pending" | "processing" | "completed" | "dead"): Promise<number> {
  const [row] = await db.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM jobs WHERE type = ${type} AND status = ${status}
  `);
  return row?.count ?? 0;
}

/**
 * Resets 'dead' jobs of this type back to 'pending' for another attempt -- the "operator
 * decided the outage is over, try again" action dlq-redrive used to perform through SQS's
 * StartMessageMoveTask. `isRetryable`, when given, lets a caller skip jobs that can never
 * succeed (mirrors the old redriveDlqSelectively's per-message classifier, e.g. an eBay
 * seller-privilege block that no retry can fix).
 */
export async function redriveDeadJobs<T = unknown>(
  db: Database,
  type: string,
  isRetryable?: (payload: T) => Promise<boolean>,
): Promise<{ redriven: number; skipped: number }> {
  const deadJobs = await db
    .select({ id: jobs.id, payload: jobs.payload })
    .from(jobs)
    .where(and(eq(jobs.type, type), eq(jobs.status, "dead")));

  let redriven = 0;
  let skipped = 0;
  for (const job of deadJobs) {
    if (isRetryable && !(await isRetryable(job.payload as T))) {
      skipped++;
      continue;
    }
    await db
      .update(jobs)
      .set({ status: "pending", attempts: 0, availableAt: new Date(), updatedAt: new Date() })
      .where(eq(jobs.id, job.id));
    redriven++;
  }
  return { redriven, skipped };
}
