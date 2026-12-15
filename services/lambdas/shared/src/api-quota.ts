import { type ApiQuota, BACKGROUND_QUOTA_SHARE, BASE_API_QUOTA, backgroundAllowance, quotaErrorKind } from "@ai-ec/core";
import { addApiUsage, markApiQuotaSpent, readApiUsage, type Database } from "@ai-ec/db";
import { hasSubrequestBudget, subrequestBudget } from "./request-scope.js";

export interface QuotaGrant {
  /** Calls this run may make under the quota (before it started). */
  allowance: number;
  /** Calls of the allowance not yet used. */
  remaining: () => number;
  /** True while one more call fits both the quota grant and the request's subrequest budget. */
  canCall: () => boolean;
}

export type QuotaRun<T> =
  | { ran: true; value: T }
  /** Skipped or cut short: the quota window is (nearly) spent. Waits for the reset; not an error. */
  | { ran: false; reason: "quota" };

/**
 * Runs background work against one provider account's quota (V14.2):
 * reads the window's usage, refuses when fewer than `minCalls` remain for background work,
 * counts the calls the work actually made (the request's fetches, which inside `fn` are all
 * this provider's), and adds them to the counters in one write. A quota error from the
 * provider marks the window spent, so later runs wait for the reset instead of retrying.
 *
 * Calls are only counted inside a Workers request scope (where fetches are counted); in Node
 * the counters are read but not advanced.
 */
export async function runWithApiQuota<T>(
  db: Database,
  scope: string,
  fn: (grant: QuotaGrant) => Promise<T>,
  options: { quota?: ApiQuota; share?: number; minCalls?: number; now?: Date } = {},
): Promise<QuotaRun<T>> {
  const quota = options.quota ?? BASE_API_QUOTA;
  const now = options.now ?? new Date();
  const allowance = backgroundAllowance(await readApiUsage(db, scope, now), quota, options.share ?? BACKGROUND_QUOTA_SHARE);
  if (allowance < (options.minCalls ?? 1)) return { ran: false, reason: "quota" };

  const startedAt = subrequestBudget().used;
  const used = () => subrequestBudget().used - startedAt;
  const remaining = () => allowance - used();
  const grant: QuotaGrant = { allowance, remaining, canCall: () => remaining() > 0 && hasSubrequestBudget(1) };
  try {
    return { ran: true, value: await fn(grant) };
  } catch (err) {
    const kind = quotaErrorKind((err as Error).message ?? "");
    if (!kind) throw err;
    await markApiQuotaSpent(db, scope, kind, quota, now);
    return { ran: false, reason: "quota" };
  } finally {
    await addApiUsage(db, scope, used(), now);
  }
}

/** Counter scope of a BASE shop: BASE's quota is per user (shop). */
export function baseQuotaScope(shopId: string): string {
  return `base:${shopId}`;
}
