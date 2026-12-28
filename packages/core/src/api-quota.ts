/**
 * External API quotas and how much of them background sync may use (V14.2).
 *
 * BASE API v1: per user (shop), 5,000 calls an hour -- reset at minute 00 -- and 100,000 a
 * day; past either, BASE answers with error `hour_api_limit` / `day_api_limit`
 * (docs.thebase.in/api, checked 2026-12-15). When the day resets is not documented; JST
 * midnight is assumed.
 *
 * Background polling (product-fetch, sales-poller, inventory-diff-check) stops at
 * BACKGROUND_QUOTA_SHARE of each window. The rest is kept for what a person or a sale
 * triggers -- pushing stock to BASE after an eBay sale must not find the quota spent.
 */
export interface ApiQuota {
  perHour: number;
  perDay: number;
}

export const BASE_API_QUOTA: ApiQuota = { perHour: 5_000, perDay: 100_000 };

export const BACKGROUND_QUOTA_SHARE = 0.8;

export interface ApiUsage {
  hour: number;
  day: number;
}

/** Calls background work may still make in the current windows (never negative). */
export function backgroundAllowance(usage: ApiUsage, quota: ApiQuota = BASE_API_QUOTA, share = BACKGROUND_QUOTA_SHARE): number {
  return Math.max(0, Math.min(Math.floor(quota.perHour * share) - usage.hour, Math.floor(quota.perDay * share) - usage.day));
}

/** Start of the clock hour containing `now`. */
export function hourWindowStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
}

const JST_OFFSET_MS = 9 * 3_600_000;

/** Start (as an instant) of the JST calendar day containing `now`. */
export function jstDayWindowStart(now: Date): Date {
  return new Date(Math.floor((now.getTime() + JST_OFFSET_MS) / 86_400_000) * 86_400_000 - JST_OFFSET_MS);
}

/** Whether every further request would fail the same way: signed out, refused, or no calls left. Anything else may be about the one thing asked for. */
export function failsForAll(err: unknown): boolean {
  const { status, message } = (err ?? {}) as { status?: unknown; message?: unknown };
  const text = typeof message === "string" ? message : "";
  return status === 401 || status === 403 || status === 429 || quotaErrorKind(text) !== null || /アクセストークン|access.?token|invalid_token|access_denied/i.test(text);
}

/** The quota error a provider returned, if `message` is one. */
export function quotaErrorKind(message: string): "hour" | "day" | null {
  if (/hour_api_limit/.test(message)) return "hour";
  if (/day_api_limit/.test(message)) return "day";
  return null;
}
