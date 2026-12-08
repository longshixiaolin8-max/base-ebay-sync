import { AutoPublishPolicy, DEFAULT_AUTO_PUBLISH_POLICY } from "@ai-ec/core";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { tenants, usageCounters } from "./schema.js";
import { startOfJstDay } from "./usage.js";

const AUTO_PUBLISH_DAILY_METRIC = "auto_publish_daily";

/** The tenant's auto-publish policy; the safe default (off) when unset or unparseable. */
export async function getAutoPublishPolicy(db: Database, tenantId: string): Promise<AutoPublishPolicy> {
  const [row] = await db.select({ policy: tenants.autoPublishPolicy }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  const parsed = AutoPublishPolicy.safeParse(row?.policy);
  return parsed.success ? parsed.data : DEFAULT_AUTO_PUBLISH_POLICY;
}

export async function setAutoPublishPolicy(db: Database, tenantId: string, policy: AutoPublishPolicy): Promise<void> {
  await db.update(tenants).set({ autoPublishPolicy: AutoPublishPolicy.parse(policy) }).where(eq(tenants.id, tenantId));
}

/**
 * Takes one slot of today's (JST) auto-publish cap, atomically -- the same guarded upsert
 * the AI quota uses, so concurrent workers can't publish past the merchant's daily limit.
 */
export async function tryReserveAutoPublishSlot(db: Database, tenantId: string, maxPerDay: number, now: Date = new Date()): Promise<boolean> {
  const periodStart = startOfJstDay(now);
  const rows = await db
    .insert(usageCounters)
    .values({ tenantId, metric: AUTO_PUBLISH_DAILY_METRIC, periodStart, count: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.tenantId, usageCounters.metric, usageCounters.periodStart],
      set: { count: sql`${usageCounters.count} + 1` },
      where: sql`${usageCounters.count} < ${maxPerDay}`,
    })
    .returning({ count: usageCounters.count });
  return rows.length > 0;
}

export async function getAutoPublishedToday(db: Database, tenantId: string, now: Date = new Date()): Promise<number> {
  const [row] = await db
    .select({ count: usageCounters.count })
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.tenantId, tenantId),
        eq(usageCounters.metric, AUTO_PUBLISH_DAILY_METRIC),
        eq(usageCounters.periodStart, startOfJstDay(now)),
      ),
    )
    .limit(1);
  return row?.count ?? 0;
}
