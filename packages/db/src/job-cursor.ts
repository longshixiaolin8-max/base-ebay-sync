import { eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { jobCursors } from "./schema.js";

export async function readJobCursor(db: Database, job: string): Promise<string | undefined> {
  const [row] = await db.select({ cursor: jobCursors.cursor }).from(jobCursors).where(eq(jobCursors.job, job)).limit(1);
  return row?.cursor;
}

/** Saves where `job` stopped, or clears it (undefined) when its round completed. */
export async function saveJobCursor(db: Database, job: string, cursor: string | undefined): Promise<void> {
  if (cursor === undefined) {
    await db.delete(jobCursors).where(eq(jobCursors.job, job));
    return;
  }
  await db
    .insert(jobCursors)
    .values({ job, cursor })
    .onConflictDoUpdate({ target: jobCursors.job, set: { cursor, updatedAt: sql`now()` } });
}
