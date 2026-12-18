import { afterEach, describe, expect, it, vi } from "vitest";
import { createStripeClient, pricingConfigMismatches, resolvePlanFromPriceId, resolvePlanPriceIds, type StripeAppCredentials } from "./stripe.js";

const baseCreds: StripeAppCredentials = {
  secretKey: "sk_test_123",
  publishableKey: "pk_test_123",
  priceId: "price_standard",
  webhookSigningSecret: "whsec_123",
};

describe("resolvePlanPriceIds", () => {
  it("always includes 'standard' from priceId, even with no priceIds configured", () => {
    expect(resolvePlanPriceIds(baseCreds)).toEqual({ standard: "price_standard" });
  });

  it("merges configured priceIds on top of the always-present standard entry", () => {
    const creds = { ...baseCreds, priceIds: { starter: "price_starter", pro: "price_pro" } };
    expect(resolvePlanPriceIds(creds)).toEqual({
      starter: "price_starter",
      pro: "price_pro",
      standard: "price_standard",
    });
  });

  it("never lets a priceIds['standard'] entry override priceId itself", () => {
    // priceId is documented as standard's one source of truth -- a stray priceIds.standard
    // entry (e.g. a copy/paste mistake while filling in the secret) must never win.
    const creds = { ...baseCreds, priceIds: { standard: "price_wrong" } };
    expect(resolvePlanPriceIds(creds).standard).toBe("price_standard");
  });
});

describe("resolvePlanFromPriceId", () => {
  it("resolves the standard plan from priceId", () => {
    expect(resolvePlanFromPriceId(baseCreds, "price_standard")).toBe("standard");
  });

  it("resolves a configured tier's plan name from its own price id", () => {
    const creds = { ...baseCreds, priceIds: { starter: "price_starter", pro: "price_pro" } };
    expect(resolvePlanFromPriceId(creds, "price_pro")).toBe("pro");
    expect(resolvePlanFromPriceId(creds, "price_starter")).toBe("starter");
  });

  it("falls back to 'standard' for a price id that matches no configured plan", () => {
    // Never silently grants an unintended tier for an unrecognized price -- same safe
    // fallback getPlanLimits() itself uses for an unrecognized plan name.
    expect(resolvePlanFromPriceId(baseCreds, "price_unknown")).toBe("standard");
  });

  it("honours a legacy ¥7,000 subscription with Pro entitlements (V12 §5)", () => {
    expect(resolvePlanFromPriceId(baseCreds, "price_1UOYeaB2xz6AKQNb4VqK6KnD")).toBe("pro");
  });
});

describe("pricingConfigMismatches", () => {
  const live = (over: Partial<StripeAppCredentials>): StripeAppCredentials => ({ ...baseCreds, secretKey: "sk_live_x", ...over });

  it("is empty when the live config uses exactly the registry's price ids", () => {
    expect(pricingConfigMismatches(live({ priceId: "price_1UkHp5B2xz6AKQNbFRDo4vGY", priceIds: { pro: "price_1UkHp7B2xz6AKQNbhHaWHt2o" } }))).toEqual([]);
  });

  it("reports a wrong or missing price and a plan the registry doesn't sell", () => {
    const problems = pricingConfigMismatches(live({ priceId: "price_1UOYeaB2xz6AKQNb4VqK6KnD", priceIds: { starter: "price_x" } }));
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(/standard: configured price_1UOYea/);
    expect(problems.join("\n")).toMatch(/pro: configured \(none\)/);
    expect(problems.join("\n")).toMatch(/starter: configured but not a plan/);
  });

  it("flags a price configured for a plan that has no approved Stripe price (Business, Free)", () => {
    const problems = pricingConfigMismatches(
      live({ priceId: "price_1UkHp5B2xz6AKQNbFRDo4vGY", priceIds: { pro: "price_1UkHp7B2xz6AKQNbhHaWHt2o", business: "price_biz" } }),
    );
    expect(problems).toEqual(["business: configured price_biz but the registry has no Stripe price for it"]);
  });

  it("skips test-mode configs, whose price ids differ by design", () => {
    expect(pricingConfigMismatches(baseCreds)).toEqual([]);
  });
});

describe("createStripeClient", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("talks to Stripe through fetch (Node's https transport never settles in the Workers runtime)", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ object: "balance", available: [{ amount: 500, currency: "jpy" }], pending: [] }), {
        status: 200,
        headers: { "content-type": "application/json", "request-id": "req_1" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const balance = await createStripeClient(baseCreds).balance.retrieve();
    expect(balance.available[0]!.amount).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://api.stripe.com/v1/balance");
  });
});
