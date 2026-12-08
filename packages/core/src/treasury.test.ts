import { describe, expect, it } from "vitest";
import { admissionDecision, DEFAULT_RESERVE_POLICY, treasuryPosition, type TreasuryInputs } from "./treasury.js";

const today = new Date("2026-12-08T00:00:00Z");
const base: TreasuryInputs = {
  confirmedBankBalanceJpy: 100_000,
  bankBalanceConfirmedOn: "2026-12-07",
  stripeAvailableJpy: 20_000,
  stripePendingJpy: 30_000,
  taxableCollectedJpy: 33_000,
  unpaidBillsJpy: 1_000,
  upcomingFixedCostsJpy: 4_800,
};
const policy = { ...DEFAULT_RESERVE_POLICY, lastMonthGrossJpy: 30_000 };

describe("treasury position", () => {
  it("counts only bank money, minus tax, refund/chargeback reserves, bills and upcoming fixed costs", () => {
    const p = treasuryPosition(base, policy, today);
    // 100,000 - 3,000 tax - 1,500 refund - 600 chargeback - 4,800 fixed - 1,000 bills
    expect(p.availableFundsJpy).toBe(89_100);
    expect(p.consumptionTaxReserveJpy).toBe(3_000);
    expect(p.inTransitJpy).toBe(50_000); // shown, never spendable
    expect(p.stale).toBe(false);
  });

  it("never treats Stripe money as cash", () => {
    const p = treasuryPosition({ ...base, confirmedBankBalanceJpy: 0, stripeAvailableJpy: 1_000_000 }, policy, today);
    expect(p.availableFundsJpy).toBeLessThan(0);
  });

  it("flags a missing or old bank confirmation as stale", () => {
    expect(treasuryPosition({ ...base, bankBalanceConfirmedOn: null }, policy, today).stale).toBe(true);
    expect(treasuryPosition({ ...base, bankBalanceConfirmedOn: "2026-11-01" }, policy, today).stale).toBe(true);
  });
});

describe("admission control", () => {
  const treasury = treasuryPosition(base, policy, today);
  const ok = { projectedPeakUtilization: 0.5, safetyFraction: 0.7, incrementalFixedCostJpy: 0, treasury, requiresManualReview: false };

  it("admits a contract that fits the current tier", () => {
    expect(admissionDecision(ok)).toEqual({ admit: true });
  });

  it("holds Business contracts for manual review", () => {
    expect(admissionDecision({ ...ok, requiresManualReview: true })).toMatchObject({ admit: false, reason: "manual_review" });
  });

  it("waitlists when capacity runs out and no upgrade path is configured", () => {
    expect(admissionDecision({ ...ok, projectedPeakUtilization: 0.8 })).toMatchObject({ admit: false, reason: "capacity" });
  });

  it("refuses an upgrade the treasury can't pay for, or can't verify", () => {
    expect(admissionDecision({ ...ok, projectedPeakUtilization: 0.8, incrementalFixedCostJpy: 200_000 })).toMatchObject({ reason: "funds" });
    const stale = treasuryPosition({ ...base, bankBalanceConfirmedOn: null }, policy, today);
    expect(admissionDecision({ ...ok, projectedPeakUtilization: 0.8, incrementalFixedCostJpy: 4_800, treasury: stale })).toMatchObject({ reason: "stale_treasury" });
  });

  it("never upgrades by itself: an affordable upgrade still waits for the operator", () => {
    expect(admissionDecision({ ...ok, projectedPeakUtilization: 0.8, incrementalFixedCostJpy: 4_800 })).toMatchObject({
      admit: false,
      reason: "upgrade_approval",
    });
  });
});
