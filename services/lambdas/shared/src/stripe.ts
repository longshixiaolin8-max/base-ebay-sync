import Stripe from "stripe";
import { PLAN_CATALOG, PLAN_IDS, isPlanId, legacyEntitlementPlan } from "@ai-ec/core";

export interface StripeAppCredentials {
  secretKey: string;
  publishableKey: string;
  /** The "standard" plan's price -- kept as the one required field so an existing,
   *  already-filled-in secret (single-tier era) keeps working unchanged after this field
   *  was joined by `priceIds` below. */
  priceId: string;
  /** Multi-tier commercial launch: additional plans' own Stripe Price ids, keyed by the
   *  same plan name packages/core/src/plan-limits.ts uses. Optional and additive --
   *  omitting it (or any one entry) just means that tier has no real Stripe price to sell
   *  yet, not a broken config. "standard" is intentionally never read from here; `priceId`
   *  above is always its source of truth, so the two can never disagree. */
  priceIds?: Record<string, string>;
  webhookSigningSecret: string;
}

/** A Stripe request that has not answered by then fails, instead of waiting the SDK's 80 s. */
export const STRIPE_TIMEOUT_MS = 20_000;

/**
 * Builds a Stripe SDK client from the stored credentials (see getAppCredentials("stripe")).
 *
 * Uses the SDK's fetch transport. The admin app's Worker bundle carries the SDK's Node build,
 * whose default transport is Node's `https` module, and in the Workers runtime a request
 * made that way never settles: checked locally in wrangler dev (2026-12-18) against a
 * reachable host, fetch answered in 0.13 s and the Node transport not within 25 s. In
 * production the daily capacity-governor never got past its Stripe read (STATE.md 58).
 * fetch is also what Stripe documents for Cloudflare Workers, and Node has it too.
 */
export function createStripeClient(creds: StripeAppCredentials): Stripe {
  return new Stripe(creds.secretKey, { httpClient: Stripe.createFetchHttpClient(), timeout: STRIPE_TIMEOUT_MS });
}

/** Every plan name this account currently has a real Stripe Price for, each mapped to that
 *  Price's id -- "standard" always included (from `priceId`), any configured `priceIds`
 *  entries added on top. Used both to resolve "which price do I charge for this plan" at
 *  checkout time and, in reverse, "which plan did this Price id's subscription just pay
 *  for" when a Stripe webhook event arrives. */
export function resolvePlanPriceIds(creds: StripeAppCredentials): Record<string, string> {
  return { ...creds.priceIds, standard: creds.priceId };
}

/** Reverse of resolvePlanPriceIds: given a Stripe Price id actually on a subscription,
 *  returns the plan name it corresponds to, or "standard" if the price id matches none of
 *  the configured plans -- the same safe fallback getPlanLimits() itself uses for an
 *  unrecognized plan name, so an unmapped price never silently grants an unintended tier. */
export function resolvePlanFromPriceId(creds: StripeAppCredentials, priceId: string): string {
  const entries = Object.entries(resolvePlanPriceIds(creds));
  return entries.find(([, id]) => id === priceId)?.[0] ?? legacyEntitlementPlan(priceId) ?? "standard";
}

/**
 * Differences between the live-mode price ids configured in STRIPE_APP_CREDENTIALS and the
 * Pricing Registry (packages/core pricing-registry.ts). Empty when they agree. Test-mode
 * keys use different price ids by nature, so only live configs are compared.
 */
export function pricingConfigMismatches(creds: StripeAppCredentials): string[] {
  if (!creds.secretKey?.startsWith("sk_live_") && !creds.secretKey?.startsWith("rk_live_")) return [];
  const configured = resolvePlanPriceIds(creds);
  const problems: string[] = [];
  for (const id of PLAN_IDS) {
    const expected = PLAN_CATALOG[id].stripe?.priceId;
    if (expected === undefined) {
      // No approved Stripe Price for this plan (Free; Business until approval). One showing up
      // in the env config means someone created a price the registry doesn't know about.
      if (configured[id] !== undefined) problems.push(`${id}: configured ${configured[id]} but the registry has no Stripe price for it`);
      continue;
    }
    if (configured[id] !== expected) problems.push(`${id}: configured ${configured[id] ?? "(none)"} but the registry says ${expected}`);
  }
  for (const plan of Object.keys(configured)) {
    if (!isPlanId(plan)) problems.push(`${plan}: configured but not a plan in the registry`);
  }
  return problems;
}
