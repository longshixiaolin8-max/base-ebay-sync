import { freePoolDailyLimit, GEMINI_FREE_POOL, minuteWindowStart, pacificDayWindowStart } from "@ai-ec/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { apiRateCounters } from "./schema.js";

/**
 * Daily request counts of the Gemini free-tier models, kept in api_rate_counters (pruned
 * after three days with the other counters):
 *   aiq:<model>:d     every request today (Pacific day, when Google resets the quota)
 *   aiq:<model>:dfree the Free plan's requests today, held to its share of the model
 *   aiq:<model>:busy  a row for a minute in which Google answered 429 -- written only then
 * Checks and increments are separate statements, so two workers at the same instant can
 * overshoot by a request or two; Google's own 429 is the hard stop behind it.
 */
const scope = (model: string, kind: "d" | "dfree" | "busy") => `aiq:${model}:${kind}`;

export async function takeAiPoolRequest(db: Database, model: string, plan: string, now: Date = new Date()): Promise<"ok" | "day" | "busy"> {
  const quota = GEMINI_FREE_POOL.find((q) => q.model === model);
  if (!quota) return "day";
  const day = pacificDayWindowStart(now);
  const minute = minuteWindowStart(now);
  const rows = await db
    .select({ scope: apiRateCounters.scope, windowStart: apiRateCounters.windowStart, calls: apiRateCounters.calls })
    .from(apiRateCounters)
    .where(inArray(apiRateCounters.scope, [scope(model, "d"), scope(model, "dfree"), scope(model, "busy")]));
  const at = (s: string, w: Date) => rows.find((r) => r.scope === s && r.windowStart.getTime() === w.getTime())?.calls ?? null;
  if (at(scope(model, "busy"), minute) !== null) return "busy";
  if ((at(scope(model, "d"), day) ?? 0) >= quota.rpd) return "day";
  const free = plan === "free";
  if (free && (at(scope(model, "dfree"), day) ?? 0) >= freePoolDailyLimit(quota, plan)) return "day";
  await db
    .insert(apiRateCounters)
    .values([{ scope: scope(model, "d"), windowStart: day, calls: 1 }, ...(free ? [{ scope: scope(model, "dfree"), windowStart: day, calls: 1 }] : [])])
    .onConflictDoUpdate({
      target: [apiRateCounters.scope, apiRateCounters.windowStart],
      set: { calls: sql`${apiRateCounters.calls} + 1`, updatedAt: sql`now()` },
    });
  return "ok";
}

export async function releaseAiPoolRequest(db: Database, model: string, plan: string, now: Date = new Date()): Promise<void> {
  const day = pacificDayWindowStart(now);
  const scopes = plan === "free" ? [scope(model, "d"), scope(model, "dfree")] : [scope(model, "d")];
  await db
    .update(apiRateCounters)
    .set({ calls: sql`greatest(${apiRateCounters.calls} - 1, 0)`, updatedAt: sql`now()` })
    .where(and(inArray(apiRateCounters.scope, scopes), eq(apiRateCounters.windowStart, day)));
}

/** Google said 429: the model is spent until the reset ("day"), or for this minute. */
export async function markAiPoolSpent(db: Database, model: string, kind: "minute" | "day", now: Date = new Date()): Promise<void> {
  const quota = GEMINI_FREE_POOL.find((q) => q.model === model);
  const row =
    kind === "day"
      ? { scope: scope(model, "d"), windowStart: pacificDayWindowStart(now), calls: quota?.rpd ?? 1 }
      : { scope: scope(model, "busy"), windowStart: minuteWindowStart(now), calls: 1 };
  await db
    .insert(apiRateCounters)
    .values(row)
    .onConflictDoUpdate({
      target: [apiRateCounters.scope, apiRateCounters.windowStart],
      set: { calls: sql`greatest(${apiRateCounters.calls}, excluded.calls)`, updatedAt: sql`now()` },
    });
}

export interface AiPoolUsage {
  model: string;
  used: number;
  freePlanUsed: number;
  limit: number;
  freePlanLimit: number;
}

/** Today's use of each pool model, for the capacity check and the operator page. */
export async function readAiPoolUsage(db: Database, now: Date = new Date()): Promise<AiPoolUsage[]> {
  const day = pacificDayWindowStart(now);
  const rows = await db
    .select({ scope: apiRateCounters.scope, calls: apiRateCounters.calls })
    .from(apiRateCounters)
    .where(and(inArray(apiRateCounters.scope, GEMINI_FREE_POOL.flatMap((q) => [scope(q.model, "d"), scope(q.model, "dfree")])), eq(apiRateCounters.windowStart, day)));
  const calls = (s: string) => rows.find((r) => r.scope === s)?.calls ?? 0;
  return GEMINI_FREE_POOL.map((q) => ({
    model: q.model,
    used: calls(scope(q.model, "d")),
    freePlanUsed: calls(scope(q.model, "dfree")),
    limit: q.rpd,
    freePlanLimit: freePoolDailyLimit(q, "free"),
  }));
}
