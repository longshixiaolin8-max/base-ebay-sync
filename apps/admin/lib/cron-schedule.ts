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
