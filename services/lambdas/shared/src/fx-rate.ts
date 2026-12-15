import type { FxQuote } from "@ai-ec/core";
import { readFxQuote, writeFxQuote } from "@ai-ec/db";
import type { getDb } from "./db.js";

export interface FxRateResult {
  fxRateUsdPerJpy: number;
  source: string;
  fetchedAt: Date;
  /** The reference rate's own date (YYYY-MM-DD), as published. */
  rateDate?: string;
}

const FX_API_URL = "https://api.frankfurter.app/latest?from=JPY&to=USD";

/**
 * Item #4 of the third hardening round ("価格の動的整合"). Fetches a real, live JPY->USD
 * rate from a free, no-API-key public FX service (Frankfurter, backed by European Central
 * Bank reference rates) rather than a hardcoded currency constant. Callers should fall back
 * to a last-resort static rate only if this call itself fails -- never invent a rate.
 */
export async function fetchFxRate(): Promise<FxRateResult> {
  const res = await fetch(FX_API_URL);
  if (!res.ok) throw new Error(`FX rate API error ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { rates?: { USD?: number }; date?: string };
  const rate = json.rates?.USD;
  if (typeof rate !== "number" || !(rate > 0)) {
    throw new Error(`FX rate API returned no usable USD rate: ${JSON.stringify(json)}`);
  }
  return {
    fxRateUsdPerJpy: rate,
    source: "frankfurter.app (ECB reference rates)",
    fetchedAt: new Date(),
    ...(typeof json.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(json.date) ? { rateDate: json.date } : {}),
  };
}

/** Re-read the reference rate at most this often: ECB publishes once per working day. */
export const FX_REFRESH_MS = 6 * 3_600_000;

/**
 * V15: the shared FX quote for the profit guard, from the DB cache (one row for every
 * tenant), refreshed from the API at most every FX_REFRESH_MS -- one external fetch per few
 * hours instead of one per listing. If the refresh fails the last stored quote is returned
 * as it is; the guard decides whether it is still fresh enough (never a static rate).
 */
export async function getFxQuote(db: ReturnType<typeof getDb>, now: Date = new Date()): Promise<FxQuote | null> {
  const cached = await readFxQuote(db);
  if (cached && now.getTime() - cached.fetchedAt.getTime() < FX_REFRESH_MS) return cached;
  try {
    const r = await fetchFxRate();
    if (!r.rateDate) return cached;
    const quote: FxQuote = { usdPerJpy: r.fxRateUsdPerJpy, rateDate: r.rateDate, fetchedAt: r.fetchedAt };
    await writeFxQuote(db, quote, r.source);
    return quote;
  } catch {
    return cached;
  }
}
