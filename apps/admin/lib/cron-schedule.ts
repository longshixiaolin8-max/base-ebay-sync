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
  /**
   * Wake the route only when its queue has work (planDispatch). `jobType`: a due pending
   * job or an abandoned processing one of that type. `deadJobTypes`: a dead job of any of
   * them. Routes without this run whenever they are due.
   */
  onlyWhen?: { jobType: string } | { deadJobTypes: readonly string[] };
}

const everyMinute = () => true;
const everyNMinutes = (n: number) => (minute: number) => minute % n === 0;

export const SCHEDULED_ROUTES: ScheduledRoute[] = [
  // Job queues (were SQS event sources): checked every minute, woken only with work.
  { path: "/api/jobs/ai-generate", due: everyMinute, onlyWhen: { jobType: "ai_generate" } },
  { path: "/api/jobs/ebay-sync", due: everyMinute, onlyWhen: { jobType: "ebay_sync" } },
  { path: "/api/jobs/shopify-sync", due: everyMinute, onlyWhen: { jobType: "shopify_sync" } },
  { path: "/api/jobs/inventory-sync", due: everyMinute, onlyWhen: { jobType: "inventory_sync" } },
  {
    path: "/api/jobs/ebay-platform-notification-poll",
    due: everyMinute,
    onlyWhen: { jobType: "ebay_platform_notification_poll" },
  },
  // Schedules (were EventBridge rules).
  { path: "/api/cron/sales-poller", due: everyMinute },
  { path: "/api/cron/product-fetch", due: everyNMinutes(15) },
  // Only dead jobs of the types it redrives (services/lambdas/dlq-redrive) give it work.
  {
    path: "/api/cron/dlq-redrive",
    due: everyNMinutes(30),
    onlyWhen: { deadJobTypes: ["ai_generate", "inventory_sync", "ebay_sync"] },
  },
  { path: "/api/cron/tenant-offboarding", due: (minute) => minute === 0 },
  { path: "/api/cron/inventory-diff-check", due: (minute, hour) => minute === 0 && hour % 6 === 0 },
  // V15: automatic repricing, hourly at :23 (DB only; one FX refresh at most every 6h).
  { path: "/api/cron/price-guard", due: (minute) => minute === 23 },
  // V14.1: once a day at 09:17 JST.
  { path: "/api/cron/capacity-governor", due: (minute, hour) => minute === 17 && hour === 0 },
];

/**
 * What an accepted eBay sale notification sets off right away, in order: the poll it queued
 * (the actual sale facts always come from eBay's orders API, never from the notification), then
 * the stock change that poll queued, which zeroes BASE. Without this both waited for the next
 * per-minute tick, one after the other -- slower than the plain per-minute poll the notification
 * is meant to beat. Each route is its own request with its own limits; claiming a job locks it
 * (FOR UPDATE SKIP LOCKED), so the tick running the same routes at the same moment is harmless.
 */
export const EBAY_NOTIFICATION_FOLLOW_UP = ["/api/jobs/ebay-platform-notification-poll", "/api/jobs/inventory-sync"] as const;

/** An eBay notification delivery (not the GET ownership check), on either delivery path. */
export function isEbayNotificationDelivery(method: string, pathname: string): boolean {
  if (method !== "POST") return false;
  return (
    pathname === "/webhooks/ebay/notifications" ||
    pathname.startsWith("/webhooks/ebay/notifications/") ||
    pathname.startsWith("/webhooks/ebay/platform-notifications/")
  );
}

export function dueRoutes(scheduledTime: number): string[] {
  return dueScheduledRoutes(scheduledTime).map((r) => r.path);
}

export function dueScheduledRoutes(scheduledTime: number): ScheduledRoute[] {
  const at = new Date(scheduledTime);
  return SCHEDULED_ROUTES.filter((r) => r.due(at.getUTCMinutes(), at.getUTCHours()));
}

/** Whether any route due at this time waits on its queue, so the dispatcher is worth asking. */
export function needsDispatch(scheduledTime: number): boolean {
  return dueScheduledRoutes(scheduledTime).some((r) => r.onlyWhen);
}

/** Every job type the due routes' conditions look at (the dispatcher's one query). */
export function gatedJobTypes(routes: readonly ScheduledRoute[]): string[] {
  const types = new Set<string>();
  for (const r of routes) {
    if (!r.onlyWhen) continue;
    if ("jobType" in r.onlyWhen) types.add(r.onlyWhen.jobType);
    else for (const t of r.onlyWhen.deadJobTypes) types.add(t);
  }
  return [...types].sort();
}

export interface QueueSignal {
  ready: boolean;
  dead: boolean;
}

/**
 * Which due routes to wake (`call`) and which to skip because their queue is empty
 * (`idle`). A job type missing from `signals` counts as having work: when in doubt, wake.
 */
export function planDispatch(
  routes: readonly ScheduledRoute[],
  signals: ReadonlyMap<string, QueueSignal>,
): { call: string[]; idle: string[] } {
  const call: string[] = [];
  const idle: string[] = [];
  for (const r of routes) {
    const gate = r.onlyWhen;
    let hasWork = true;
    if (gate && "jobType" in gate) hasWork = signals.get(gate.jobType)?.ready ?? true;
    else if (gate) hasWork = gate.deadJobTypes.some((t) => signals.get(t)?.dead ?? true);
    (hasWork ? call : idle).push(r.path);
  }
  return { call, idle };
}

/**
 * The routes to wake from the dispatcher's answer (`{ ok, result: { call } }`), kept to the
 * due ones. Undefined when the answer is unusable -- the caller then wakes every due route.
 */
export function dispatchedRoutes(body: string, due: readonly string[]): string[] | undefined {
  try {
    const call = (JSON.parse(body) as { result?: { call?: unknown } }).result?.call;
    if (!Array.isArray(call) || !call.every((p) => typeof p === "string")) return undefined;
    return due.filter((p) => call.includes(p));
  } catch {
    return undefined;
  }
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

/**
 * The "最後のエラー" cell: an error the route has run fine since is shown as past (with when),
 * not as a live problem. The full message stays available as the cell's title.
 */
export function lastErrorCell(record: ScheduledRunRecord | undefined): { text: string; recovered: boolean } | null {
  if (!record?.lastError) return null;
  const recovered =
    record.consecutiveFailures === 0 &&
    record.lastOkAt !== null &&
    (record.lastErrorAt === null || Date.parse(record.lastOkAt) > Date.parse(record.lastErrorAt));
  return { text: record.lastError, recovered };
}
