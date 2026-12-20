import { describe, expect, it } from "vitest";
import { GATE_FRESH_MS, GATE_STALE_MS, decideGate, readGatePass, writeGatePass } from "./auth-gate";

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

const both = { base: true, ebay: true };
const page = { onOnboardingPage: false };

describe("decideGate", () => {
  it("passes and remembers a usable, fully connected tenant", () => {
    expect(decideGate("trialing", both, page)).toEqual({ decision: "ok", cacheable: true });
    expect(decideGate("active", both, page)).toEqual({ decision: "ok", cacheable: true });
  });

  it("sends unpaid tenants to billing, never remembered", () => {
    for (const s of ["trial_expired", "pending_payment", "past_due", "canceled"] as const) {
      expect(decideGate(s, both, page)).toEqual({ decision: "billing", cacheable: false });
    }
  });

  it("keeps canceled_grace read-only access without onboarding, not remembered", () => {
    expect(decideGate("canceled_grace", { base: false, ebay: false }, page)).toEqual({ decision: "ok", cacheable: false });
  });

  it("sends a usable tenant with no channel at all to onboarding, except on onboarding itself", () => {
    expect(decideGate("active", { base: false, ebay: false }, page).decision).toBe("onboarding");
    expect(decideGate("active", { base: false, ebay: false }, { onOnboardingPage: true })).toEqual({ decision: "ok", cacheable: false });
  });

  it("lets a BASE-only or eBay-only seller in, and remembers the pass", () => {
    expect(decideGate("active", { base: true, ebay: false }, page)).toEqual({ decision: "ok", cacheable: true });
    expect(decideGate("trialing", { base: false, ebay: true }, page)).toEqual({ decision: "ok", cacheable: true });
  });

  it("fails open (but remembers nothing) when billing or oauth can't be read", () => {
    expect(decideGate(null, null, page)).toEqual({ decision: "ok", cacheable: false });
    expect(decideGate("active", null, page)).toEqual({ decision: "ok", cacheable: false });
  });
});

describe("gate pass storage", () => {
  it("is fresh, then stale, then gone", () => {
    const s = memoryStorage();
    writeGatePass(s, "u1", 1_000, true);
    expect(readGatePass(s, "u1", 1_000 + GATE_FRESH_MS - 1)).toBe("fresh");
    expect(readGatePass(s, "u1", 1_000 + GATE_FRESH_MS)).toBe("stale");
    expect(readGatePass(s, "u1", 1_000 + GATE_STALE_MS)).toBe("none");
  });

  it("is per user, and a failed check removes the pass", () => {
    const s = memoryStorage();
    writeGatePass(s, "u1", 1_000, true);
    expect(readGatePass(s, "u2", 1_001)).toBe("none");
    writeGatePass(s, "u1", 2_000, false);
    expect(readGatePass(s, "u1", 2_001)).toBe("none");
  });

  it("ignores garbage, future timestamps and missing storage", () => {
    const s = memoryStorage();
    s.setItem("gate:v1:u1", "{not json");
    expect(readGatePass(s, "u1", 5)).toBe("none");
    s.setItem("gate:v1:u1", JSON.stringify({ at: 10_000 }));
    expect(readGatePass(s, "u1", 5)).toBe("none");
    expect(readGatePass(undefined, "u1", 5)).toBe("none");
    expect(() => writeGatePass(undefined, "u1", 5, true)).not.toThrow();
  });
});
