/**
 * The Gemini free-tier model pool: every AI call is served from Google's free tier first,
 * spread over the models whose free quotas suit the work, and only a paying plan may ever
 * fall through to a billed key -- and only once the whole pool is spent for the day.
 *
 * Quotas are per model and per project (not per key). These numbers are what AI Studio's
 * rate-limit page showed for the platform's free-tier project on 2026-12-19; Google does not
 * publish them and may change them, which is why the router also obeys the 429s it gets
 * (a "per day" 429 marks that model spent until the reset).
 */

export interface FreeModelQuota {
  model: string;
  /** Requests per minute / tokens per minute / requests per day on the free tier. */
  rpm: number;
  tpm: number;
  rpd: number;
  /** Reads photos. */
  images: boolean;
  /**
   * Share of the model's daily requests the Free plan may use. The rest is kept for paying
   * customers, so a busy day of free users can never leave them without AI. Plentiful
   * models need no reserve.
   */
  freePlanShare: number;
}

export const GEMINI_FREE_POOL: readonly FreeModelQuota[] = [
  { model: "gemini-3.1-flash-lite", rpm: 15, tpm: 250_000, rpd: 500, images: true, freePlanShare: 0.5 },
  { model: "gemini-3.5-flash-lite", rpm: 15, tpm: 250_000, rpd: 500, images: true, freePlanShare: 0.5 },
  { model: "gemma-4-26b-a4b-it", rpm: 30, tpm: 16_000, rpd: 14_400, images: true, freePlanShare: 1 },
  { model: "gemma-4-31b-it", rpm: 30, tpm: 16_000, rpd: 14_400, images: true, freePlanShare: 1 },
];

/** "photo": reading product photos, where the Flash-Lite models read small print best
 *  (tested 2026-12-19: both read the model number off a game case; Gemma 4 26B did not).
 *  "text": text-only work, the same order -- quality first, Gemma's large quota behind it. */
export type AiTaskKind = "photo" | "text";

const ORDER: Record<AiTaskKind, readonly string[]> = {
  photo: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemma-4-26b-a4b-it", "gemma-4-31b-it"],
  text: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemma-4-31b-it", "gemma-4-26b-a4b-it"],
};

export function freePoolOrder(kind: AiTaskKind): FreeModelQuota[] {
  return ORDER[kind].map((m) => GEMINI_FREE_POOL.find((q) => q.model === m)!).filter((q) => kind !== "photo" || q.images);
}

/** Requests a day the given plan may use of this model. */
export function freePoolDailyLimit(quota: FreeModelQuota, plan: string): number {
  return plan === "free" ? Math.floor(quota.rpd * quota.freePlanShare) : quota.rpd;
}

/** The billed model a paying plan falls back to once the free pool is spent. */
export const GEMINI_PAID_FALLBACK_MODEL = "gemini-3.1-flash-lite";

const PACIFIC = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
  hourCycle: "h23",
});

/** Pacific wall-clock time at `t`, read as if it were UTC, minus `t`: the zone offset. */
function pacificOffsetMs(t: number): number {
  const p = Object.fromEntries(PACIFIC.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(t / 1000) * 1000;
}

/**
 * Start of the Pacific calendar day containing `now`: when Gemini's per-day quotas reset
 * ("RPD quotas reset at midnight Pacific time"). 17:00 JST in winter, 16:00 in summer.
 */
export function pacificDayWindowStart(now: Date): Date {
  const t = now.getTime();
  const wall = new Date(t + pacificOffsetMs(t));
  const midnightWall = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
  // The offset at midnight can differ from now's on a daylight-saving change day.
  let start = midnightWall - pacificOffsetMs(midnightWall);
  start = midnightWall - pacificOffsetMs(start);
  return new Date(start);
}

/** When the per-day quotas next reset. */
export function nextPacificDayStart(now: Date): Date {
  // 26h past today's start always lands in the next Pacific day (days are 23-25h long).
  return pacificDayWindowStart(new Date(pacificDayWindowStart(now).getTime() + 26 * 3_600_000));
}

export function minuteWindowStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000);
}
