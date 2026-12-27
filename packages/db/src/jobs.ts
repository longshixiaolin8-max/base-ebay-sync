import { isPlanId, PLAN_CATALOG } from "@ai-ec/core";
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

/** Several jobs in one statement: all of them are queued, or none. */
export async function enqueueJobs(db: Database, type: string, payloads: readonly unknown[]): Promise<void> {
  if (payloads.length === 0) return;
  await db.insert(jobs).values(payloads.map((payload) => ({ type, payload: payload as object })));
}

/** A claimed job left 'processing' this long is assumed abandoned (the worker was stopped
 *  mid-batch: a deploy, a crash, a Workers CPU or wall-time limit) and is handed back. Far
 *  above any real batch's run time; a job that really was still running is protected from
 *  double work by its worker's own idempotency keys, as with any retry. */
export const STALE_PROCESSING_MINUTES = 30;

/** Scheduling weight of a tenant's plan (Pricing Registry); unknown plans and jobs without
 *  a tenant count as 1, the weight that is never starved. */
function weightOfPlan(plan: string | undefined): number {
  const weight = plan !== undefined && isPlanId(plan) ? PLAN_CATALOG[plan].schedulingWeight : 1;
  return weight > 0 ? weight : 1;
}

export interface FairClaimCandidate {
  id: string;
  /** payload.tenantId, or '' for a job without one. */
  tenantKey: string;
  availableAt: Date;
}

export interface FairClaimPlan {
  ids: string[];
  /** New pass per tenant that got jobs this time. */
  passes: Map<string, number>;
  /** New clock of the job type (never moves backwards). */
  clock: number;
}

/**
 * Chooses which of the candidates to claim -- weighted fair queuing across tenants (stride
 * scheduling). Each tenant's k-th oldest due job (k from 0) gets the virtual time
 * start + k / weight, where start is the tenant's pass, or the clock if the tenant is new
 * or has fallen behind it; the `limit` lowest virtual times win, the older job on a tie.
 * So with a Business (weight 4) and a Standard (weight 1) tenant both backlogged, every
 * five claimed jobs are four and one -- and a claim of one job at a time alternates by
 * pass instead of always taking the oldest job in the table.
 *
 * Candidates must hold each tenant's jobs oldest first. Pure; the caller persists the
 * result (claimPendingJobs).
 */
export function planFairClaim(
  candidates: readonly FairClaimCandidate[],
  limit: number,
  state: { passes: ReadonlyMap<string, number>; clock: number },
  weightOf: (tenantKey: string) => number,
): FairClaimPlan {
  const starts = new Map<string, number>();
  const nth = new Map<string, number>();
  const scored = candidates.map((c) => {
    let start = starts.get(c.tenantKey);
    if (start === undefined) {
      start = Math.max(state.passes.get(c.tenantKey) ?? state.clock, state.clock);
      starts.set(c.tenantKey, start);
    }
    const k = nth.get(c.tenantKey) ?? 0;
    nth.set(c.tenantKey, k + 1);
    return { c, vtime: start + k / weightOf(c.tenantKey) };
  });
  scored.sort(
    (a, b) =>
      a.vtime - b.vtime ||
      a.c.availableAt.getTime() - b.c.availableAt.getTime() ||
      (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0),
  );
  const chosen = scored.slice(0, Math.max(0, limit));

  const claimedPerTenant = new Map<string, number>();
  for (const { c } of chosen) claimedPerTenant.set(c.tenantKey, (claimedPerTenant.get(c.tenantKey) ?? 0) + 1);
  const passes = new Map<string, number>();
  for (const [tenantKey, n] of claimedPerTenant) passes.set(tenantKey, starts.get(tenantKey)! + n / weightOf(tenantKey));

  // The clock follows the tenant furthest behind among those competing now, so a tenant
  // that joins later starts level with it -- never below everyone (no catch-up burst) and
  // never above (no penalty for having been quiet).
  let clock = state.clock;
  if (starts.size > 0) {
    clock = Infinity;
    for (const [tenantKey, start] of starts) clock = Math.min(clock, passes.get(tenantKey) ?? start);
  }
  return { ids: chosen.map(({ c }) => c.id), passes, clock };
}

/**
 * Hands back jobs of this type that have sat in 'processing' longer than
 * STALE_PROCESSING_MINUTES, counting the abandoned run as an attempt (so a job that kills
 * its worker every time still ends up 'dead' instead of looping). Returns how many moved.
 */
export async function reclaimStaleJobs(db: Database, type: string, staleAfterMinutes = STALE_PROCESSING_MINUTES): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`
    UPDATE jobs SET
      attempts = attempts + 1,
      last_error = ${`abandoned: still processing after ${staleAfterMinutes} minutes (the worker stopped before settling it)`},
      status = CASE WHEN attempts + 1 >= max_attempts THEN 'dead' ELSE 'pending' END,
      available_at = now(),
      updated_at = now()
    WHERE type = ${type} AND status = 'processing'
      AND updated_at < now() - make_interval(mins => ${staleAfterMinutes})
    RETURNING id
  `);
  return rows.length;
}

/** Finished jobs are kept this long, then deleted (pruneCompletedJobs). */
export const COMPLETED_JOB_RETENTION_DAYS = 30;
const PRUNE_BATCH = 5_000;
const PRUNE_MAX_BATCHES = 20;

/**
 * Deletes jobs that finished ('completed') more than `retentionDays` ago, in batches of
 * PRUNE_BATCH (at most PRUNE_MAX_BATCHES a call; the rest goes the next day). Returns how
 * many rows went.
 *
 * A finished job is a work record nobody reads again: workers and the safety checks only
 * look at pending and processing jobs (claimPendingJobs, the sales poller's dedupe, the
 * product un-import check), dlq-redrive at dead ones, and the scaling snapshot counts
 * yesterday's jobs. It is also most of the database growth the capacity model expects
 * (docs/commerce-os/CAPACITY-WORKERS.md §5: one eBay sync job is 300 B, about 200 a day per
 * Standard tenant). Dead jobs, orders, inventory events and the audit log are kept.
 */
export async function pruneCompletedJobs(db: Database, retentionDays = COMPLETED_JOB_RETENTION_DAYS): Promise<number> {
  let deleted = 0;
  for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch++) {
    const rows = await db.execute<{ id: string }>(sql`
      DELETE FROM jobs WHERE id IN (
        SELECT id FROM jobs
         WHERE status = 'completed' AND updated_at < now() - make_interval(days => ${retentionDays})
         LIMIT ${PRUNE_BATCH}
      )
      RETURNING id
    `);
    deleted += rows.length;
    if (rows.length < PRUNE_BATCH) break;
  }
  return deleted;
}

/** What a job type's queue holds right now, as far as a scheduled route cares (jobWorkSignals). */
export interface JobWorkSignal {
  /** A worker would claim something: a pending job that is due, or a stale 'processing' one to hand back. */
  ready: boolean;
  /** At least one job is 'dead' (what dlq-redrive looks at). */
  dead: boolean;
}

/**
 * For each job type, whether its queue has anything a worker or dlq-redrive would act on --
 * one statement of index probes (jobs_type_status_available_at_idx), no rows read. The
 * Cloudflare cron dispatcher (apps/admin /api/cron/dispatch) asks this once a minute and
 * wakes only the routes that have work: almost every minute every queue is empty, and
 * waking a route anyway cost one Worker invocation and one database connection each.
 * "ready" covers the same rows claimPendingJobs would act on: pending and due, or
 * processing for longer than staleAfterMinutes (reclaimStaleJobs).
 */
export async function jobWorkSignals(
  db: Database,
  types: readonly string[],
  staleAfterMinutes = STALE_PROCESSING_MINUTES,
): Promise<Map<string, JobWorkSignal>> {
  const signals = new Map<string, JobWorkSignal>();
  if (types.length === 0) return signals;
  const rows = await db.execute<{ type: string; ready: boolean; dead: boolean }>(sql`
    SELECT t.type,
      (EXISTS (SELECT 1 FROM jobs j WHERE j.type = t.type AND j.status = 'pending' AND j.available_at <= now())
        OR EXISTS (SELECT 1 FROM jobs j WHERE j.type = t.type AND j.status = 'processing'
                     AND j.updated_at < now() - make_interval(mins => ${staleAfterMinutes}))) AS ready,
      EXISTS (SELECT 1 FROM jobs j WHERE j.type = t.type AND j.status = 'dead') AS dead
    FROM (VALUES ${sql.join(
      types.map((type) => sql`(${type})`),
      sql`, `,
    )}) AS t(type)
  `);
  for (const row of rows) signals.set(row.type, { ready: row.ready === true, dead: row.dead === true });
  return signals;
}

/**
 * Atomically claims up to `limit` due jobs of this type, moving them to 'processing', and
 * shares the claim fairly between tenants (planFairClaim): one tenant's 10,000-product
 * import no longer makes every other tenant's inventory and order sync wait behind it, and
 * a higher plan gets a larger share in proportion to its schedulingWeight, never all of it.
 *
 * Each tenant's oldest due jobs are read with `FOR UPDATE SKIP LOCKED`, so a concurrent
 * claim can never take the same row; candidates that lose the fair pick are released when
 * the transaction ends. Abandoned 'processing' jobs are handed back first (reclaimStaleJobs).
 */
export async function claimPendingJobs<T = unknown>(db: Database, type: string, limit: number): Promise<Job<T>[]> {
  if (limit <= 0) return [];
  await reclaimStaleJobs(db, type);

  return db.transaction(async (tx) => {
    // Distinct tenants with pending jobs of this type, by skip scan over
    // jobs_type_status_tenant_available_at_idx (one index probe per tenant), then each
    // tenant's oldest due jobs. A tenant can never need more than `limit` candidates.
    const candidateRows = await tx.execute<{ id: string; tenantKey: string; availableAt: Date | string }>(sql`
      WITH RECURSIVE tenant_keys(tenant_key) AS (
        (SELECT coalesce(payload ->> 'tenantId', '') FROM jobs
          WHERE type = ${type} AND status = 'pending'
          ORDER BY coalesce(payload ->> 'tenantId', '') LIMIT 1)
        UNION ALL
        SELECT (SELECT coalesce(j.payload ->> 'tenantId', '') FROM jobs j
                 WHERE j.type = ${type} AND j.status = 'pending'
                   AND coalesce(j.payload ->> 'tenantId', '') > tk.tenant_key
                 ORDER BY coalesce(j.payload ->> 'tenantId', '') LIMIT 1)
          FROM tenant_keys tk WHERE tk.tenant_key IS NOT NULL
      )
      SELECT c.id, tk.tenant_key AS "tenantKey", c.available_at AS "availableAt"
        FROM tenant_keys tk
        CROSS JOIN LATERAL (
          SELECT j.id, j.available_at FROM jobs j
           WHERE j.type = ${type} AND j.status = 'pending'
             AND coalesce(j.payload ->> 'tenantId', '') = tk.tenant_key
             AND j.available_at <= now()
           ORDER BY j.available_at, j.id
           LIMIT ${limit}
           FOR UPDATE SKIP LOCKED
        ) c
       WHERE tk.tenant_key IS NOT NULL
       ORDER BY tk.tenant_key, c.available_at, c.id
    `);
    const candidates: FairClaimCandidate[] = Array.from(candidateRows).map((r) => ({
      id: r.id,
      tenantKey: r.tenantKey,
      availableAt: r.availableAt instanceof Date ? r.availableAt : new Date(r.availableAt),
    }));
    if (candidates.length === 0) return [];

    const tenantKeys = [...new Set(candidates.map((c) => c.tenantKey))];
    const uuidKeys = tenantKeys.filter((k) => UUID_RE.test(k));
    const plans = new Map<string, string>();
    if (uuidKeys.length > 0) {
      const planRows = await tx.execute<{ id: string; plan: string }>(sql`
        SELECT id::text AS id, plan FROM tenants WHERE id IN (${sql.join(uuidKeys.map((k) => sql`${k}::uuid`), sql`, `)})
      `);
      for (const r of planRows) plans.set(r.id, r.plan);
    }
    const stateRows = await tx.execute<{ tenantKey: string; pass: number }>(sql`
      SELECT tenant_key AS "tenantKey", pass FROM job_scheduler_state
       WHERE job_type = ${type} AND tenant_key IN (${sql.join([CLOCK_KEY, ...tenantKeys].map((k) => sql`${k}`), sql`, `)})
    `);
    const passes = new Map<string, number>();
    let clock = 0;
    for (const r of stateRows) {
      if (r.tenantKey === CLOCK_KEY) clock = Number(r.pass);
      else passes.set(r.tenantKey, Number(r.pass));
    }

    const plan = planFairClaim(candidates, limit, { passes, clock }, (k) => weightOfPlan(plans.get(k)));
    if (plan.ids.length === 0) return [];

    const claimed = await tx.execute<{ id: string; type: string; payload: T; attempts: number; maxAttempts: number }>(sql`
      UPDATE jobs SET status = 'processing', updated_at = now()
       WHERE id IN (${sql.join(plan.ids.map((id) => sql`${id}::uuid`), sql`, `)})
      RETURNING id, type, payload, attempts, max_attempts AS "maxAttempts"
    `);

    // greatest(): a concurrent claim that read an older pass must not move a tenant back.
    const writes = [...plan.passes.entries(), [CLOCK_KEY, plan.clock] as const];
    await tx.execute(sql`
      INSERT INTO job_scheduler_state (job_type, tenant_key, pass, updated_at)
      VALUES ${sql.join(writes.map(([k, p]) => sql`(${type}, ${k}, ${p}, now())`), sql`, `)}
      ON CONFLICT (job_type, tenant_key)
      DO UPDATE SET pass = greatest(job_scheduler_state.pass, excluded.pass), updated_at = now()
    `);

    // Hand jobs back in the order the fair pick chose them.
    const byId = new Map(Array.from(claimed).map((r) => [r.id, r]));
    return plan.ids
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => r !== undefined)
      .map(({ id, type: jobType, payload, attempts, maxAttempts }) => ({ id, type: jobType, payload, attempts, maxAttempts }));
  });
}

/** job_scheduler_state row holding a job type's clock (never a tenant id: those are uuids). */
const CLOCK_KEY = "*";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    WHERE type = ${type} AND status = 'pending' AND coalesce(payload ->> 'tenantId', '') = ${tenantId}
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

/** With `easeOff`, a job that keeps failing is given up this long after it was asked for. */
export const EASE_OFF_DAYS = 3;

/**
 * Resets 'dead' jobs of this type back to 'pending' for another attempt -- the "operator
 * decided the outage is over, try again" action dlq-redrive used to perform through SQS's
 * StartMessageMoveTask. `isRetryable`, when given, lets a caller skip jobs that can never
 * succeed (mirrors the old redriveDlqSelectively's per-message classifier, e.g. an eBay
 * seller-privilege block that no retry can fix). With `easeOff`, a job waits as long as it has
 * been failing so far before each new round, and is left alone after EASE_OFF_DAYS: one that can
 * never succeed would otherwise be tried for good, spending the free AI allowance.
 */
export async function redriveDeadJobs<T = unknown>(
  db: Database,
  type: string,
  isRetryable?: (payload: T) => Promise<boolean>,
  opts: { easeOff?: boolean } = {},
): Promise<{ redriven: number; skipped: number }> {
  // updated_at is when the job died.
  const due = opts.easeOff
    ? sql`now() - ${jobs.updatedAt} >= ${jobs.updatedAt} - ${jobs.createdAt} AND ${jobs.createdAt} > now() - make_interval(days => ${EASE_OFF_DAYS})`
    : undefined;
  const deadJobs = await db
    .select({ id: jobs.id, payload: jobs.payload })
    .from(jobs)
    .where(and(eq(jobs.type, type), eq(jobs.status, "dead"), due));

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
