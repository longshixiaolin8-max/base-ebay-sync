import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCALING_POLICY,
  type ScalingInputs,
  ScalingPolicy,
  forecastDaysTo,
  freeTierLimitFor,
  scalingDecision,
  upgradeOptions,
} from "./scaling.js";
import { simulateRevenueLinkedScaling } from "./scaling-simulation.js";
import type { TreasuryPosition } from "./treasury.js";

const DB_LIMIT = freeTierLimitFor("dbStorage", []);
const JOBS_LIMIT = freeTierLimitFor("jobsPerDay", []);

function treasury(available: number, stale = false): TreasuryPosition {
  return {
    availableFundsJpy: available,
    consumptionTaxReserveJpy: 0,
    refundReserveJpy: 0,
    chargebackReserveJpy: 0,
    fixedCostReserveJpy: 0,
    unpaidBillsJpy: 0,
    inTransitJpy: 0,
    stale,
  };
}

function inputs(dbFraction: number, over: Partial<ScalingInputs> = {}): ScalingInputs {
  return {
    readings: [
      { resource: "dbStorage", used: DB_LIMIT * dbFraction, limit: DB_LIMIT, unit: "bytes" },
      { resource: "jobsPerDay", used: JOBS_LIMIT * 0.1, limit: JOBS_LIMIT, unit: "ops/day" },
    ],
    history: {},
    treasury: treasury(1_000_000),
    policy: DEFAULT_SCALING_POLICY,
    monthlyRecurringRevenueJpy: 100_000,
    overduePayouts: 0,
    aiCostTodayMilliJpy: 0,
    aiCostDailyAverageMilliJpy: 0,
    usdJpyMarket: null,
    ...over,
  };
}

describe("forecastDaysTo", () => {
  it("projects linear growth to the target", () => {
    const hist = [
      { day: "2027-01-01", used: 100 },
      { day: "2027-01-02", used: 110 },
      { day: "2027-01-03", used: 120 },
    ];
    expect(forecastDaysTo(hist, 200)).toBe(8);
  });
  it("is null without growth and 0 once reached", () => {
    expect(forecastDaysTo([{ day: "2027-01-01", used: 5 }], 10)).toBeNull();
    expect(forecastDaysTo([{ day: "2027-01-01", used: 5 }, { day: "2027-01-02", used: 4 }], 10)).toBeNull();
    expect(forecastDaysTo([{ day: "2027-01-01", used: 10 }], 10)).toBe(0);
  });
});

describe("scalingDecision", () => {
  it("does nothing on a quiet free tier", () => {
    const d = scalingDecision(inputs(0.3));
    expect(d.action).toEqual({ kind: "none" });
    expect(d).toMatchObject({ serviceMode: "normal", signupsOpen: true, monthlyInfraCostJpy: 0 });
  });

  it("starts forecasting at 70% (prepare), without spending or closing signups", () => {
    const d = scalingDecision(inputs(0.72));
    expect(d.action.kind).toBe("prepare");
    expect(d.signupsOpen).toBe(true);
  });

  it("flags a resource that will reach its limit within the lead time, even below 70%", () => {
    const history = { dbStorage: Array.from({ length: 5 }, (_, i) => ({ day: `2027-01-0${i + 1}`, used: DB_LIMIT * (0.4 + i * 0.05) })) };
    const d = scalingDecision(inputs(0.6, { history }));
    expect(d.resources.find((r) => r.resource === "dbStorage")).toMatchObject({ status: "upgrade", daysToLimit: 8 });
    expect(d.action.kind).toBe("request_approval");
  });

  it("at 90% with revenue and funds, asks for approval with instructions -- never upgrades on its own", () => {
    const d = scalingDecision(inputs(0.92));
    expect(d.action.kind).toBe("request_approval");
    if (d.action.kind !== "request_approval") throw new Error();
    expect(d.action.option.id).toBe("supabase_pro");
    expect(d.action.detail).toContain("Supabase ダッシュボード");
    expect(d.action.detail).toContain("予算の承認が必要");
    expect(d.signupsOpen).toBe(false); // existing customers first while the upgrade is pending
    expect(d.serviceMode).toBe("normal");
  });

  it("auto_upgrade only when pre-approved, within budget and cap, AND the provider has an API", () => {
    const policy = ScalingPolicy.parse({ approvedMonthlyBudgetJpy: 10_000, autoUpgradePreapproved: true, maxAutoUpgradeJpyPerMonth: 10_000 });
    // No provider offers an official API for the plan change today.
    expect(scalingDecision(inputs(0.92, { policy })).action.kind).toBe("request_approval");
    expect(upgradeOptions().every((o) => !o.automatable)).toBe(true);
  });

  it("without the funds for the upgrade's runway, goes to protect mode", () => {
    const d = scalingDecision(inputs(0.95, { treasury: treasury(5_000) }));
    expect(d.action).toMatchObject({ kind: "insufficient_funds", shortfallJpy: 12_000 - 5_000 });
    expect(d).toMatchObject({ serviceMode: "protect", signupsOpen: false });
  });

  it("without revenue to pay the monthly fee (free users only), goes to protect mode", () => {
    const d = scalingDecision(inputs(0.95, { monthlyRecurringRevenueJpy: 0 }));
    expect(d.action.kind).toBe("insufficient_funds");
    expect(d.serviceMode).toBe("protect");
  });

  it("never spends on a stale bank confirmation", () => {
    const d = scalingDecision(inputs(0.95, { treasury: treasury(1_000_000, true) }));
    expect(d.action.kind).toBe("insufficient_funds");
    expect(d.alerts.map((a) => a.kind)).toContain("stale_treasury");
  });

  it("protects when the treasury is already short, whatever the usage", () => {
    const d = scalingDecision(inputs(0.1, { treasury: treasury(-1) }));
    expect(d.serviceMode).toBe("protect");
    expect(d.signupsClosedReason).toContain("利用可能資金が不足");
  });

  it("raises FX, usage-anomaly, payout-delay, deficit and budget alerts", () => {
    const policy = ScalingPolicy.parse({ activeUpgrades: ["supabase_pro"], approvedMonthlyBudgetJpy: 1_000 });
    const d = scalingDecision(
      inputs(0.01, {
        policy,
        usdJpyMarket: 175,
        aiCostTodayMilliJpy: 600_000,
        aiCostDailyAverageMilliJpy: 100_000,
        overduePayouts: 1,
        monthlyRecurringRevenueJpy: 2_980,
      }),
    );
    expect(d.alerts.map((a) => a.kind).sort()).toEqual(["budget_exceeded", "deficit", "fx", "payout_delay", "usage_anomaly"]);
    expect(d.serviceMode).toBe("protect"); // spending above what was approved
  });

  it("does not put AI cost through an infrastructure upgrade (each plan's AI budget bounds it)", () => {
    const d = scalingDecision({
      ...inputs(0.1),
      readings: [...inputs(0.1).readings, { resource: "aiCost", used: 95, limit: 100, unit: "yen" }],
    });
    expect(d.action.kind).toBe("none");
    expect(d.alerts.map((a) => a.kind)).toContain("ai_budget");
  });

  it("treats an unused zero limit (no AI budget before the first paying tenant) as fine", () => {
    const readings = [...inputs(0.1).readings, { resource: "aiCost" as const, used: 0, limit: 0, unit: "yen" }];
    const d = scalingDecision({ ...inputs(0.1), readings, history: { aiCost: [{ day: "2026-12-08", used: 0 }] } });
    expect(d.resources.find((r) => r.resource === "aiCost")).toMatchObject({ status: "ok", daysToWatch: null, daysToLimit: null });
    expect(d.alerts.map((a) => a.kind)).not.toContain("ai_budget");

    const used = scalingDecision({ ...inputs(0.1), readings: [...inputs(0.1).readings, { resource: "aiCost", used: 5, limit: 0, unit: "yen" }] });
    expect(used.resources.find((r) => r.resource === "aiCost")?.status).toBe("upgrade");
  });
});

describe("simulateRevenueLinkedScaling (mock, from ¥0 and no customers)", () => {
  it("every upgrade is asked for only once revenue and banked funds pay for it", () => {
    for (const mix of [{ standard: 2 }, { standard: 1, pro: 1 }, { pro: 1 }, { standard: 5 }]) {
      const months = simulateRevenueLinkedScaling({ months: 24, newContractsPerMonth: mix });
      for (const m of months) {
        expect(m.bankJpy).toBeGreaterThanOrEqual(0);
        if (m.upgrade) expect(m.bankJpy).toBeGreaterThan(0);
      }
      expect(months.some((m) => m.serviceMode === "protect")).toBe(false);
      expect(months.at(-1)!.infraCostJpy).toBeGreaterThan(0); // it did leave the free tier
    }
  });

  it("free-only growth never forces spending: signups close instead", () => {
    const months = simulateRevenueLinkedScaling({ months: 12, newContractsPerMonth: { free: 20 } });
    expect(months.every((m) => m.infraCostJpy === 0)).toBe(true);
    expect(months.at(-1)!.signupsOpen).toBe(false);
    expect(months.at(-1)!.contracts.free).toBe(months[1]!.contracts.free);
  });

  it("without operator approval it stops taking contracts at the limit instead of overrunning it", () => {
    const months = simulateRevenueLinkedScaling({ months: 18, newContractsPerMonth: { standard: 5 }, approveRequests: false });
    expect(months.every((m) => m.infraCostJpy === 0)).toBe(true);
    expect(Math.max(...months.map((m) => m.jobsFraction))).toBeLessThan(1);
  });
});
