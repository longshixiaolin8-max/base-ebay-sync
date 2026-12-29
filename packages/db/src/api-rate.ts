import { type ApiQuota, type ApiUsage, hourWindowStart, jstDayWindowStart } from "@ai-ec/core";
import { and, inArray, lt, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { apiRateCounters } from "./schema.js";

/**
 * Per-scope API call counters (V14.2), e.g. scope "base:<shop_id>": the current hour's and
 * JST day's calls, kept as two rows (`<scope>:h`, `<scope>:d`). Writes are one upsert per
 * poll, adding what that poll actually used.
 */
function windows(scope: string, now: Date) {
  return [
    { scope: `${scope}:h`, windowStart: hourWindowStart(now) },
    { scope: `${scope}:d`, windowStart: jstDayWindowStart(now) },
  ];
}

export async function readApiUsage(db: Database, scope: string, now: Date = new Date()): Promise<ApiUsage> {
  const [hour, day] = windows(scope, now);
  const rows = await db
    .select({ scope: apiRateCounters.scope, windowStart: apiRateCounters.windowStart, calls: apiRateCounters.calls })
    .from(apiRateCounters)
    .where(inArray(apiRateCounters.scope, [hour!.scope, day!.scope]));
  const callsOf = (w: { scope: string; windowStart: Date }) =>
    rows.find((r) => r.scope === w.scope && r.windowStart.getTime() === w.windowStart.getTime())?.calls ?? 0;
  return { hour: callsOf(hour!), day: callsOf(day!) };
}

export async function addApiUsage(db: Database, scope: string, calls: number, now: Date = new Date()): Promise<void> {
  if (calls <= 0) return;
  await db
    .insert(apiRateCounters)
    .values(windows(scope, now).map((w) => ({ ...w, calls })))
    .onConflictDoUpdate({
      target: [apiRateCounters.scope, apiRateCounters.windowStart],
      set: { calls: sql`${apiRateCounters.calls} + excluded.calls`, updatedAt: sql`now()` },
    });
}

/**
 * The provider said the quota is spent (it may count calls this platform did not make, such
 * as the shop's other apps): record the window as full, so background work waits for the
 * reset instead of trying again every minute.
 */
export async function markApiQuotaSpent(db: Database, scope: string, kind: "hour" | "day", quota: ApiQuota, now: Date = new Date()): Promise<void> {
  const w = windows(scope, now)[kind === "hour" ? 0 : 1]!;
  const calls = kind === "hour" ? quota.perHour : quota.perDay;
  await db
    .insert(apiRateCounters)
    .values({ ...w, calls })
    .onConflictDoUpdate({
      target: [apiRateCounters.scope, apiRateCounters.windowStart],
      set: { calls: sql`greatest(${apiRateCounters.calls}, excluded.calls)`, updatedAt: sql`now()` },
    });
}

/** Takes one of `limit` a day (Japanese day) for this scope. False when they are gone. */
export async function takeDailySlot(db: Database, scope: string, limit: number, now: Date = new Date()): Promise<boolean> {
  const [row] = await db
    .insert(apiRateCounters)
    .values({ ...windows(scope, now)[1]!, calls: 1 })
    .onConflictDoUpdate({
      target: [apiRateCounters.scope, apiRateCounters.windowStart],
      set: { calls: sql`${apiRateCounters.calls} + 1`, updatedAt: sql`now()` },
      setWhere: lt(apiRateCounters.calls, limit),
    })
    .returning({ calls: apiRateCounters.calls });
  return row !== undefined;
}

/** Drops windows that ended more than two days ago. Returns how many rows went. */
export async function pruneApiRateCounters(db: Database, now: Date = new Date()): Promise<number> {
  const rows = await db
    .delete(apiRateCounters)
    .where(and(lt(apiRateCounters.windowStart, new Date(now.getTime() - 3 * 86_400_000))))
    .returning({ scope: apiRateCounters.scope });
  return rows.length;
}
