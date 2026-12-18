import { asc, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { scheduledRuns } from "./schema.js";

/** A success refreshes the row at most this often, so per-minute routes add few writes. */
export const SCHEDULED_RUN_OK_REFRESH_MINUTES = 5;
const MAX_ERROR_CHARS = 500;

export interface ScheduledRunOutcome {
  route: string;
  ok: boolean;
  durationMs: number;
  error?: string;
}

/**
 * Records one invocation of a scheduled route. Every failure is written (and counted);
 * a success only when the row is new, was failing, or its last success is older than
 * SCHEDULED_RUN_OK_REFRESH_MINUTES -- one statement either way, no read first.
 */
export async function recordScheduledRun(db: Database, outcome: ScheduledRunOutcome): Promise<void> {
  const durationMs = Math.max(0, Math.min(2_147_483_647, Math.round(outcome.durationMs)));
  if (outcome.ok) {
    await db.execute(sql`
      INSERT INTO scheduled_runs (route, last_ok_at, last_duration_ms, consecutive_failures, updated_at)
      VALUES (${outcome.route}, now(), ${durationMs}, 0, now())
      ON CONFLICT (route) DO UPDATE
        SET last_ok_at = now(), last_duration_ms = excluded.last_duration_ms, consecutive_failures = 0, updated_at = now()
        WHERE scheduled_runs.consecutive_failures > 0
           OR scheduled_runs.last_ok_at IS NULL
           OR scheduled_runs.last_ok_at < now() - make_interval(mins => ${SCHEDULED_RUN_OK_REFRESH_MINUTES})`);
    return;
  }
  const error = (outcome.error ?? "unknown error").slice(0, MAX_ERROR_CHARS);
  await db.execute(sql`
    INSERT INTO scheduled_runs (route, last_error_at, last_error, last_duration_ms, consecutive_failures, updated_at)
    VALUES (${outcome.route}, now(), ${error}, ${durationMs}, 1, now())
    ON CONFLICT (route) DO UPDATE
      SET last_error_at = now(), last_error = excluded.last_error, last_duration_ms = excluded.last_duration_ms,
          consecutive_failures = scheduled_runs.consecutive_failures + 1, updated_at = now()`);
}

/**
 * Records a success for several routes at once, with the same "at most every
 * SCHEDULED_RUN_OK_REFRESH_MINUTES" rule as recordScheduledRun. The cron dispatcher uses it
 * for the routes it did not wake because their queue was empty: checking the queue and
 * finding nothing to do is that minute's run, so the route does not look late.
 */
export async function recordScheduledRunsOk(db: Database, routes: readonly string[], durationMs: number): Promise<void> {
  // One row per route: a repeated route would make ON CONFLICT update the same row twice (an error).
  const unique = [...new Set(routes)];
  if (unique.length === 0) return;
  const ms = Math.max(0, Math.min(2_147_483_647, Math.round(durationMs)));
  await db.execute(sql`
    INSERT INTO scheduled_runs (route, last_ok_at, last_duration_ms, consecutive_failures, updated_at)
    VALUES ${sql.join(
      unique.map((route) => sql`(${route}, now(), ${ms}, 0, now())`),
      sql`, `,
    )}
    ON CONFLICT (route) DO UPDATE
      SET last_ok_at = now(), last_duration_ms = excluded.last_duration_ms, consecutive_failures = 0, updated_at = now()
      WHERE scheduled_runs.consecutive_failures > 0
         OR scheduled_runs.last_ok_at IS NULL
         OR scheduled_runs.last_ok_at < now() - make_interval(mins => ${SCHEDULED_RUN_OK_REFRESH_MINUTES})`);
}

export type ScheduledRunRow = typeof scheduledRuns.$inferSelect;

export async function listScheduledRuns(db: Database): Promise<ScheduledRunRow[]> {
  return db.select().from(scheduledRuns).orderBy(asc(scheduledRuns.route));
}

/** A missed run is retried at most this often, so a route that keeps failing is not woken every minute. */
export const CATCH_UP_RETRY_MINUTES = 60;

export interface CatchUpCandidate {
  route: string;
  /** The route is behind when its last success is older than this (or it never succeeded). */
  staleAfterMinutes: number;
}

/**
 * Which of `candidates` missed their scheduled run and should run now (the cron
 * dispatcher's catch-up). A route qualifies when its last success is older than its
 * staleAfterMinutes, or it has none; it is claimed by stamping a "catch-up:<route>" row in
 * job_cursors, and a stamp younger than `retryMinutes` blocks it. One statement, so two
 * ticks racing each other cannot both claim the same route.
 */
export async function claimCatchUpRuns(
  db: Database,
  candidates: readonly CatchUpCandidate[],
  retryMinutes: number = CATCH_UP_RETRY_MINUTES,
): Promise<string[]> {
  const unique = [...new Map(candidates.map((c) => [c.route, c])).values()];
  if (unique.length === 0) return [];
  const rows = await db.execute<{ job: string }>(sql`
    WITH c(route, stale_after) AS (
      VALUES ${sql.join(
        unique.map(
          (c) => sql`(${c.route}::text, ${Math.max(1, Math.round(c.staleAfterMinutes))}::int)`,
        ),
        sql`, `,
      )}
    ), behind AS (
      SELECT c.route FROM c LEFT JOIN scheduled_runs r ON r.route = c.route
      WHERE r.last_ok_at IS NULL OR r.last_ok_at < now() - make_interval(mins => c.stale_after)
    )
    INSERT INTO job_cursors (job, cursor, updated_at)
    SELECT 'catch-up:' || route, 'attempted', now() FROM behind
    ON CONFLICT (job) DO UPDATE SET updated_at = now()
      WHERE job_cursors.updated_at < now() - make_interval(mins => ${Math.max(1, Math.round(retryMinutes))})
    RETURNING job`);
  return [...rows].map((r) => r.job.slice("catch-up:".length)).sort();
}
