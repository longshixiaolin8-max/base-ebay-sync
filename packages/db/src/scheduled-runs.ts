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

export type ScheduledRunRow = typeof scheduledRuns.$inferSelect;

export async function listScheduledRuns(db: Database): Promise<ScheduledRunRow[]> {
  return db.select().from(scheduledRuns).orderBy(asc(scheduledRuns.route));
}
