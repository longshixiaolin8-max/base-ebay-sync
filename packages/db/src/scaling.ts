import { DEFAULT_SCALING_POLICY, type ScalingDecision, ScalingPolicy } from "@ai-ec/core";
import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { platformSettings, scalingSnapshots } from "./schema.js";
import { startOfJstDay } from "./usage.js";

/**
 * Storage for revenue-linked scaling (V14.1): the operator's policy, what the platform uses,
 * and the governor's daily decision. The decision itself is computed in @ai-ec/core.
 */

const POLICY_KEY = "scaling_policy";

/** The operator's policy; the safe default (stay free, nothing pre-approved) when unset or
 *  unreadable. */
export async function getScalingPolicy(db: Database): Promise<ScalingPolicy> {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, POLICY_KEY)).limit(1);
  const parsed = ScalingPolicy.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_SCALING_POLICY };
}

export async function setScalingPolicy(db: Database, policy: unknown, updatedBy: string): Promise<ScalingPolicy> {
  const value = ScalingPolicy.parse(policy);
  await db
    .insert(platformSettings)
    .values({ key: POLICY_KEY, value, updatedBy, updatedAt: new Date() })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedBy, updatedAt: new Date() } });
  return value;
}

export interface PlatformUsage {
  dbBytes: number;
  /** AI spend this UTC month across all tenants, as settled in usage_counters. */
  aiCostMonthMilliJpy: number;
  /** Jobs created during the previous full JST day (the governor runs after it ends). */
  jobsYesterday: number;
  tenants: number;
  products: number;
}

export async function measurePlatformUsage(db: Database, now: Date = new Date()): Promise<PlatformUsage> {
  const today = startOfJstDay(now);
  const yesterday = new Date(today.getTime() - 86_400_000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [row] = await db.execute<{ db_bytes: string; ai: string | null; jobs: string; tenants: string; products: string }>(sql`
    SELECT
      pg_database_size(current_database())::text AS db_bytes,
      (SELECT sum("count")::text FROM usage_counters WHERE metric = 'ai_cost_mjpy' AND period_start = ${monthStart.toISOString()}::timestamptz) AS ai,
      (SELECT count(*)::text FROM jobs WHERE created_at >= ${yesterday.toISOString()}::timestamptz AND created_at < ${today.toISOString()}::timestamptz) AS jobs,
      (SELECT count(*)::text FROM tenants) AS tenants,
      (SELECT count(*)::text FROM product_master) AS products`);
  return {
    dbBytes: Number(row!.db_bytes),
    aiCostMonthMilliJpy: Number(row!.ai ?? 0),
    jobsYesterday: Number(row!.jobs),
    tenants: Number(row!.tenants),
    products: Number(row!.products),
  };
}

export interface ScalingSnapshot {
  takenOn: string;
  readings: unknown;
  decision: ScalingDecision;
}

/**
 * Records the day's measurement and decision. Idempotent per day: a second run on the same
 * day replaces that day's row. Returns the latest snapshot as it was before this write (the
 * same day's earlier run, else the previous day), so the caller can tell whether the decision
 * changed -- a re-run with the same outcome is not a change.
 */
export async function recordScalingSnapshot(
  db: Database,
  takenOn: string,
  readings: unknown,
  decision: ScalingDecision,
): Promise<ScalingSnapshot | null> {
  const [previous] = await db
    .select()
    .from(scalingSnapshots)
    .where(sql`${scalingSnapshots.takenOn} <= ${takenOn}`)
    .orderBy(desc(scalingSnapshots.takenOn))
    .limit(1);
  await db
    .insert(scalingSnapshots)
    .values({ takenOn, readings, decision })
    .onConflictDoUpdate({ target: scalingSnapshots.takenOn, set: { readings, decision, updatedAt: new Date() } });
  return previous ? { takenOn: previous.takenOn, readings: previous.readings, decision: previous.decision as ScalingDecision } : null;
}

export async function getScalingHistory(db: Database, days: number): Promise<ScalingSnapshot[]> {
  const rows = await db.select().from(scalingSnapshots).orderBy(desc(scalingSnapshots.takenOn)).limit(days);
  return rows.reverse().map((r) => ({ takenOn: r.takenOn, readings: r.readings, decision: r.decision as ScalingDecision }));
}

/** A decision older than this is ignored: if the governor stops running, the platform goes
 *  back to normal rather than staying closed on a days-old reading. */
const DECISION_MAX_AGE_DAYS = 3;

export interface ServiceState {
  serviceMode: "normal" | "protect";
  signupsOpen: boolean;
  reason: string | null;
}

/** What the request paths enforce: whether new signups are open, and whether non-critical
 *  paid work (AI generation and suggestions) is paused. Inventory and order sync never ask. */
export async function getServiceState(db: Database, now: Date = new Date()): Promise<ServiceState> {
  const [latest] = await db.select().from(scalingSnapshots).orderBy(desc(scalingSnapshots.takenOn)).limit(1);
  const fresh = latest && now.getTime() - Date.parse(`${latest.takenOn}T00:00:00+09:00`) <= DECISION_MAX_AGE_DAYS * 86_400_000;
  if (!fresh) return { serviceMode: "normal", signupsOpen: true, reason: null };
  const d = latest.decision as ScalingDecision;
  return {
    serviceMode: d.serviceMode ?? "normal",
    signupsOpen: d.signupsOpen ?? true,
    reason: d.signupsClosedReason ?? (d.protectReasons?.join(" / ") || null),
  };
}

/** YYYY-MM-DD of the JST calendar day containing `now`. */
export function jstDay(now: Date = new Date()): string {
  return new Date(startOfJstDay(now).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}
