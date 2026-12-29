/**
 * Provider pricing registry -- every external price, free-tier limit and commercial-use
 * condition this platform's cost model depends on, in one place with its source and the
 * date it was last checked. Nothing else in the codebase may restate these numbers.
 *
 * Verification status matters more than the number. On 2026-12-08 the development
 * sandbox could not reach developers.cloudflare.com, supabase.com or vercel.com (DNS
 * blocked by the network policy), so every value below is `verified: false`: it is the
 * initial reference value given in the V12 brief, or -- where the brief gives none -- the
 * maintainer's best knowledge, clearly marked. None of them may be shown to customers or
 * used for a commercial launch decision until someone re-checks the source URL and flips
 * `verified` with a new `checkedOn` date.
 */

export interface SourcedValue {
  value: number;
  unit: string;
  source: string;
  /** ISO date the value was compared against `source`; null = never checked against it. */
  checkedOn: string | null;
  verified: boolean;
  /** Where the number came from when it is not verified. */
  provenance: "v12_brief" | "maintainer_estimate" | "official";
  note?: string;
}

const CF_WORKERS = "https://developers.cloudflare.com/workers/platform/pricing/";
const CF_WORKERS_AI = "https://developers.cloudflare.com/workers-ai/platform/pricing/";
const CF_QUEUES = "https://developers.cloudflare.com/queues/platform/pricing/";
const SUPABASE = "https://supabase.com/pricing";
const VERCEL_HOBBY = "https://vercel.com/docs/plans/hobby";
const STRIPE_JP = "https://stripe.com/jp/pricing";

function brief(value: number, unit: string, source: string, note?: string): SourcedValue {
  return { value, unit, source, checkedOn: null, verified: false, provenance: "v12_brief", note };
}
function estimate(value: number, unit: string, source: string, note: string): SourcedValue {
  return { value, unit, source, checkedOn: null, verified: false, provenance: "maintainer_estimate", note };
}
function official(value: number, unit: string, source: string, checkedOn: string, note?: string): SourcedValue {
  return { value, unit, source, checkedOn, verified: true, provenance: "official", note };
}

/** Free-tier ceilings of the target stack (Cloudflare Workers + Supabase). */
export const PLATFORM_FREE_TIER = {
  cloudflareWorkersRequestsPerDay: brief(100_000, "requests/day", CF_WORKERS),
  cloudflareQueuesOpsPerDay: brief(10_000, "operations/day", CF_QUEUES),
  cloudflareWorkersAiNeuronsPerDay: brief(10_000, "neurons/day", CF_WORKERS_AI),
  supabaseDbBytes: brief(500 * 1024 * 1024, "bytes/project", SUPABASE),
  supabaseUncachedEgressBytesPerMonth: brief(5 * 1024 ** 3, "bytes/month", SUPABASE),
  supabaseAuthMau: brief(50_000, "MAU", SUPABASE),
} as const;

/** Paid tiers the business would move to once revenue covers them (Stage 3, §12). */
export const PLATFORM_PAID_TIER = {
  cloudflareWorkersPaidUsdPerMonth: brief(5, "USD/month", CF_WORKERS, "base fee; usage beyond the included amounts is billed on top"),
  supabaseProUsdPerMonth: brief(25, "USD/month", SUPABASE, "base fee; compute, disk and egress beyond included amounts are billed on top"),
  cloudflareWorkersAiUsdPer1kNeurons: brief(0.011, "USD/1,000 neurons", CF_WORKERS_AI),
  supabaseEgressUsdPerGb: estimate(0.09, "USD/GB", SUPABASE, "traffic past what the plan includes"),
  // What the base fees include -- maintainer estimates, needed to know when Stage 3 itself
  // runs out. Usage beyond them is billed and is NOT modelled yet.
  cloudflareWorkersPaidIncludedRequestsPerMonth: estimate(10_000_000, "requests/month", CF_WORKERS, "included in Workers Paid"),
  cloudflareQueuesPaidIncludedOpsPerMonth: estimate(1_000_000, "operations/month", CF_QUEUES, "included in Workers Paid"),
  supabaseProIncludedDbBytes: estimate(8 * 1024 ** 3, "bytes", SUPABASE, "disk included in Pro"),
  supabaseProIncludedEgressBytesPerMonth: estimate(250 * 1024 ** 3, "bytes/month", SUPABASE, "egress included in Pro"),
} as const;

/** Commercial-use conditions that gate an architecture decision, not a cost. */
export const COMMERCIAL_USE_CONDITIONS = {
  vercelHobby: {
    commercialUseAllowed: false,
    source: VERCEL_HOBBY,
    checkedOn: null,
    verified: false,
    note: "V12 brief: Hobby is non-commercial only. The production app currently runs on a Vercel Hobby team -- a blocker for paid launch on Vercel, one reason for the Cloudflare move.",
  },
  geminiFreeTier: {
    commercialUseAllowed: null,
    source: "https://ai.google.dev/gemini-api/terms",
    checkedOn: null,
    verified: false,
    note: "Maintainer understanding (unverified): on the unpaid tier Google may use prompts and outputs to improve its products. Customer product data must not go there until the terms are checked (V12 §20).",
  },
} as const;

/** Stripe's domestic card fee. Unverified; the account's real fee is on its own invoices. */
export const STRIPE_FEE = {
  domesticCardPercent: estimate(3.6, "% of charge", STRIPE_JP, "standard JP card rate as the maintainer understands it; check the account's actual rate"),
  billingPercent: estimate(0.7, "% of charge", STRIPE_JP, "Stripe Billing, on top of the card fee; both are billed with tax"),
} as const;

/** Yen per US dollar used for every USD-priced cost. Deliberately pessimistic (a weak yen
 *  raises USD costs), and overridable per call for the FX-shock simulation. */
export const DEFAULT_USD_JPY = estimate(160, "JPY/USD", "operator setting", "pessimistic planning rate, not a market quote");

export type AiProviderId = "gemini" | "openai" | "workers-ai";

export interface AiModelPrice {
  provider: AiProviderId;
  model: string;
  /** USD per 1M input / output tokens on the paid tier. */
  inputUsdPerMTok: SourcedValue;
  outputUsdPerMTok: SourcedValue;
  /** "high" models are reserved for complex products (V12 §8). */
  tier: "low_cost" | "high";
}

const GEMINI_PRICING = "https://ai.google.dev/gemini-api/docs/pricing";
/** Where GEMINI_PRICING redirects to now; the page the 2026-12-19 check read. */
const GEMINI_PRICING_NOW = "https://aistudio.google.com/docs/pricing";
const OPENAI_PRICING = "https://openai.com/api/pricing/";

/**
 * Per-model token prices. Only models the code can actually call are listed (packages/ai
 * model-client.ts: Gemini and OpenAI). All are maintainer estimates until checked.
 */
export const AI_MODEL_PRICES: Record<string, AiModelPrice> = {
  // The default since 2026-12-19: API keys created now get 404 "no longer available to new
  // users" from both 2.5 models below (checked with a new free-tier key on 2026-12-19).
  "gemini-3.1-flash-lite": {
    provider: "gemini",
    model: "gemini-3.1-flash-lite",
    inputUsdPerMTok: official(0.25, "USD/1M input tokens", GEMINI_PRICING_NOW, "2026-12-19", "paid tier; text/image/video"),
    outputUsdPerMTok: official(1.5, "USD/1M output tokens", GEMINI_PRICING_NOW, "2026-12-19", "paid tier; includes thinking tokens"),
    tier: "low_cost",
  },
  "gemini-3.5-flash-lite": {
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    inputUsdPerMTok: official(0.3, "USD/1M input tokens", GEMINI_PRICING_NOW, "2026-12-19", "paid tier"),
    outputUsdPerMTok: official(2.5, "USD/1M output tokens", GEMINI_PRICING_NOW, "2026-12-19", "paid tier; includes thinking tokens"),
    tier: "high",
  },
  // Kept for keys created before the cutoff, which may still call them.
  "gemini-2.5-flash-lite": {
    provider: "gemini",
    model: "gemini-2.5-flash-lite",
    inputUsdPerMTok: estimate(0.1, "USD/1M input tokens", GEMINI_PRICING, "paid tier"),
    outputUsdPerMTok: estimate(0.4, "USD/1M output tokens", GEMINI_PRICING, "paid tier"),
    tier: "low_cost",
  },
  "gemini-2.5-flash": {
    provider: "gemini",
    model: "gemini-2.5-flash",
    inputUsdPerMTok: estimate(0.3, "USD/1M input tokens", GEMINI_PRICING, "paid tier"),
    outputUsdPerMTok: estimate(2.5, "USD/1M output tokens", GEMINI_PRICING, "paid tier"),
    tier: "high",
  },
  "gpt-4o-mini": {
    provider: "openai",
    model: "gpt-4o-mini",
    inputUsdPerMTok: estimate(0.15, "USD/1M input tokens", OPENAI_PRICING, "standard tier"),
    outputUsdPerMTok: estimate(0.6, "USD/1M output tokens", OPENAI_PRICING, "standard tier"),
    tier: "low_cost",
  },
};

/** A model this registry has no price for is billed at the most expensive known price, so
 *  an unknown model can never look cheaper than it is. */
function priceFor(model: string): AiModelPrice {
  const known = AI_MODEL_PRICES[model];
  if (known) return known;
  const all = Object.values(AI_MODEL_PRICES);
  const maxIn = Math.max(...all.map((m) => m.inputUsdPerMTok.value));
  const maxOut = Math.max(...all.map((m) => m.outputUsdPerMTok.value));
  return {
    provider: "gemini",
    model,
    inputUsdPerMTok: estimate(maxIn, "USD/1M input tokens", "fallback", "unknown model: priced at the highest known rate"),
    outputUsdPerMTok: estimate(maxOut, "USD/1M output tokens", "fallback", "unknown model: priced at the highest known rate"),
    tier: "high",
  };
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/** Cost of one call in milli-yen (integer, rounded up -- never under-count spend). */
export function aiCallCostMilliJpy(model: string, usage: TokenUsage, usdJpy: number = DEFAULT_USD_JPY.value): number {
  const p = priceFor(model);
  const usd = (usage.inputTokens * p.inputUsdPerMTok.value + usage.outputTokens * p.outputUsdPerMTok.value) / 1_000_000;
  return Math.ceil(usd * usdJpy * 1000);
}

/**
 * The most one AI product processing may consume. Reserved against the tenant's monthly AI
 * budget before the call and settled to the measured usage after it (V12 §8). Output is a
 * hard cap -- model-client.ts sends it as max output tokens -- so the reservation is a true
 * ceiling for output; input is bounded by the prompt builder (title + description + a
 * handful of attributes) and padded generously.
 */
export const AI_PROCESSING_CEILING: TokenUsage = { inputTokens: 8_000, outputTokens: 8_192 };

/** Whether the configured provider account bills per call. "free" = a no-charge tier, so
 *  calls cost 0 yen (but are still counted against the plan's processing limits). */
export type AiBillingMode = "free" | "paid";

export function aiReservationMilliJpy(model: string, billing: AiBillingMode, usdJpy?: number): number {
  return billing === "free" ? 0 : aiCallCostMilliJpy(model, AI_PROCESSING_CEILING, usdJpy);
}

export function aiSettledMilliJpy(model: string, billing: AiBillingMode, usage: TokenUsage | null, usdJpy?: number): number {
  if (billing === "free") return 0;
  // No usage reported (provider omitted it) -> keep the full reservation rather than guess low.
  return usage ? aiCallCostMilliJpy(model, usage, usdJpy) : aiReservationMilliJpy(model, billing, usdJpy);
}

/** Every value in this file that still has to be checked before commercial launch. */
export function unverifiedProviderValues(): string[] {
  const out: string[] = [];
  const walk = (prefix: string, obj: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === "object" && "verified" in v) {
        if (!(v as { verified: boolean }).verified) out.push(`${prefix}.${k}`);
      } else if (v && typeof v === "object") walk(`${prefix}.${k}`, v as Record<string, unknown>);
    }
  };
  walk("PLATFORM_FREE_TIER", PLATFORM_FREE_TIER);
  walk("PLATFORM_PAID_TIER", PLATFORM_PAID_TIER);
  walk("COMMERCIAL_USE_CONDITIONS", COMMERCIAL_USE_CONDITIONS);
  walk("STRIPE_FEE", STRIPE_FEE);
  walk("AI_MODEL_PRICES", AI_MODEL_PRICES as unknown as Record<string, unknown>);
  return out;
}
