import { describe, expect, it } from "vitest";
import { autoPublishReadiness, type ReadinessFacts } from "./auto-publish-readiness.js";

const all: ReadinessFacts = {
  baseConnected: true,
  ebayConnected: true,
  ebayPoliciesConfigured: true,
  ebayLocationConfigured: true,
  intlShippingSet: true,
  profitPolicySet: true,
  fx: { fresh: true },
  autoPublishEnabled: true,
  feesAcknowledged: true,
};

describe("autoPublishReadiness", () => {
  it("is ready only when every step is done", () => {
    const r = autoPublishReadiness(all);
    expect(r.ready).toBe(true);
    expect(r.next).toBeNull();
    expect(r.steps.map((s) => s.key)).toEqual([
      "base_connected", "ebay_connected", "ebay_policies", "ebay_location", "intl_shipping", "profit_policy", "fx_rate", "auto_publish",
    ]);
  });

  it("points at the first missing step, in setup order", () => {
    const r = autoPublishReadiness({ ...all, intlShippingSet: false, profitPolicySet: false, autoPublishEnabled: false });
    expect(r.ready).toBe(false);
    expect(r.next?.key).toBe("intl_shipping");
    expect(r.steps.filter((s) => !s.ok).map((s) => s.key)).toEqual(["intl_shipping", "profit_policy", "auto_publish"]);
  });

  it("treats a missing or stale FX rate as not ready, with nothing for the merchant to do", () => {
    for (const fx of [null, { fresh: false }]) {
      const r = autoPublishReadiness({ ...all, fx });
      expect(r.next).toMatchObject({ key: "fx_rate", href: null });
    }
  });

  it("does not count auto-publish as on without the listing-fee acknowledgement", () => {
    expect(autoPublishReadiness({ ...all, feesAcknowledged: false }).next?.key).toBe("auto_publish");
  });
});
