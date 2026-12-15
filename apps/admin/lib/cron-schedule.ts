/**
 * Every scheduled route and when it runs (UTC), for the Cloudflare Worker's single
 * per-minute Cron Trigger (worker.ts). One trigger instead of one per route: the Workers
 * Free plan allows only a handful of Cron Triggers per account. Same intervals as the
 * pg_cron table in docs/vercel-cron-setup.md, which this replaces.
 */
export interface ScheduledRoute {
  path: string;
  /** True when the route is due in this UTC minute. */
  due: (minute: number, hour: number) => boolean;
}

const everyMinute = () => true;
const everyNMinutes = (n: number) => (minute: number) => minute % n === 0;

export const SCHEDULED_ROUTES: ScheduledRoute[] = [
  // Job queues (were SQS event sources).
  { path: "/api/jobs/ai-generate", due: everyMinute },
  { path: "/api/jobs/ebay-sync", due: everyMinute },
  { path: "/api/jobs/shopify-sync", due: everyMinute },
  { path: "/api/jobs/inventory-sync", due: everyMinute },
  { path: "/api/jobs/ebay-platform-notification-poll", due: everyMinute },
  // Schedules (were EventBridge rules).
  { path: "/api/cron/sales-poller", due: everyMinute },
  { path: "/api/cron/product-fetch", due: everyNMinutes(15) },
  { path: "/api/cron/dlq-redrive", due: everyNMinutes(30) },
  { path: "/api/cron/tenant-offboarding", due: (minute) => minute === 0 },
  { path: "/api/cron/inventory-diff-check", due: (minute, hour) => minute === 0 && hour % 6 === 0 },
  // V15: automatic repricing, hourly at :23 (DB only; one FX refresh at most every 6h).
  { path: "/api/cron/price-guard", due: (minute) => minute === 23 },
  // V14.1: once a day at 09:17 JST.
  { path: "/api/cron/capacity-governor", due: (minute, hour) => minute === 17 && hour === 0 },
];

export function dueRoutes(scheduledTime: number): string[] {
  const at = new Date(scheduledTime);
  return SCHEDULED_ROUTES.filter((r) => r.due(at.getUTCMinutes(), at.getUTCHours())).map((r) => r.path);
}

/** Longest wait, in minutes, between two runs of a route over a day (1 for per-minute routes). */
export function maxGapMinutes(route: ScheduledRoute): number {
  const day = 24 * 60;
  const dueAt: number[] = [];
  for (let m = 0; m < day; m++) if (route.due(m % 60, Math.floor(m / 60))) dueAt.push(m);
  if (dueAt.length === 0) return Infinity;
  let gap = dueAt[0]! + day - dueAt[dueAt.length - 1]!;
  for (let i = 1; i < dueAt.length; i++) gap = Math.max(gap, dueAt[i]! - dueAt[i - 1]!);
  return gap;
}

/** A success is written at most this often per route (SCHEDULED_RUN_OK_REFRESH_MINUTES in @ai-ec/db). */
const OK_REFRESH_MINUTES = 5;
/** Slack for a tick that starts late or a run that takes a while. */
const LATE_MINUTES = 3;

export interface ScheduledRunRecord {
  route: string;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
  consecutiveFailures: number;
}

export type RunHealth = "ok" | "failing" | "late" | "never";

/**
 * Whether a scheduled route is really running, from its scheduled_runs record:
 * never = no record since the table existed (the trigger or the route never ran);
 * failing = its latest run threw; late = no success for longer than its schedule allows.
 */
export function runHealth(route: ScheduledRoute, record: ScheduledRunRecord | undefined, now: number): RunHealth {
  if (!record) return "never";
  if (record.consecutiveFailures > 0) return "failing";
  if (!record.lastOkAt) return "never";
  const allowedMinutes = maxGapMinutes(route) + OK_REFRESH_MINUTES + LATE_MINUTES;
  return now - Date.parse(record.lastOkAt) > allowedMinutes * 60_000 ? "late" : "ok";
}
