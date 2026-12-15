import { readJobCursor, saveJobCursor, type Database } from "@ai-ec/db";

/**
 * Runs one call of a cursor-based job (V14.2) so that no round is ever cut short for good.
 *
 * Within a tick the worker re-calls a job with `after` = the `next` it returned, up to a
 * limit (apps/admin/worker.ts). If the round still is not done there, the cursor is saved
 * here, and the next tick's fresh call (`after` undefined) resumes at it instead of starting
 * over -- otherwise tenants late in the order would never be reached under load. The saved
 * cursor is cleared when a round completes. Costs one read per tick and one write per
 * continuation; nothing when rounds fit in one call.
 */
export async function runResumableJob(
  db: Database,
  job: string,
  after: string | undefined,
  run: (after: string | undefined) => Promise<{ next?: string }>,
): Promise<{ next?: string }> {
  const fresh = after === undefined;
  const stored = fresh ? await readJobCursor(db, job) : undefined;
  const result = await run(after ?? stored);
  if (result.next !== undefined) await saveJobCursor(db, job, result.next);
  else if (!fresh || stored !== undefined) await saveJobCursor(db, job, undefined);
  return result;
}
