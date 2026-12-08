import { DEFAULT_COST_COEFFICIENTS, type TenantWorkload, dailyLoad } from "./capacity-model.js";
import { PLAN_CATALOG, type PlanId, monthlyRevenueJpy } from "./pricing-registry.js";
import {
  DEFAULT_SCALING_POLICY,
  type ScalingAction,
  type ScalingPolicy,
  type UsagePoint,
  freeTierLimitFor,
  scalingDecision,
} from "./scaling.js";
import { treasuryPosition } from "./treasury.js";
import { planEconomicsAtMaxUse } from "./unit-economics.js";

/**
 * Month-by-month mock of revenue-linked scaling (V14.1 "模擬試験・原価検証"): contracts grow
 * from zero, the governor's decision runs on the modelled usage each month, and the operator
 * approves every upgrade it asks for. Answers: when does a paid tier become necessary, and is
 * it already paid for by customers' revenue at that point? Starting capital is 0.
 *
 * Deliberately conservative: every contract uses its full AI allowance (planEconomicsAtMaxUse),
 * and stored products are `productFillRatio` of each plan's limit.
 */
export interface SimulationOptions {
  months: number;
  newContractsPerMonth: Partial<Record<PlanId, number>>;
  productFillRatio?: number;
  workload?: TenantWorkload;
  /** Operator approves each request (and the budget for it) in the month it appears. */
  approveRequests?: boolean;
}

export interface SimulationMonth {
  month: number;
  contracts: Partial<Record<PlanId, number>>;
  mrrJpy: number;
  dbFraction: number;
  jobsFraction: number;
  action: ScalingAction["kind"];
  upgrade: string | null;
  serviceMode: "normal" | "protect";
  signupsOpen: boolean;
  infraCostJpy: number;
  /** Bank after this month: revenue net of tax, Stripe and AI at max use, minus infrastructure. */
  bankJpy: number;
}

const DEFAULT_WORKLOAD: TenantWorkload = { newProductsPerDay: 50, changeEventsPerDay: 20, ordersPerDay: 10, imagesPerProduct: 5 };

export function simulateRevenueLinkedScaling(opts: SimulationOptions): SimulationMonth[] {
  const fill = opts.productFillRatio ?? 0.5;
  const workload = opts.workload ?? DEFAULT_WORKLOAD;
  const c = DEFAULT_COST_COEFFICIENTS;
  const contracts: Partial<Record<PlanId, number>> = {};
  let policy: ScalingPolicy = { ...DEFAULT_SCALING_POLICY };
  let bank = 0;
  let orderBytes = 0;
  const dbHist: UsagePoint[] = [];
  const jobsHist: UsagePoint[] = [];
  const out: SimulationMonth[] = [];

  for (let m = 1; m <= opts.months; m++) {
    // Closed signups (protect mode, or a resource at 90% awaiting an upgrade): no growth.
    if (out[out.length - 1]?.signupsOpen ?? true) {
      for (const [plan, n] of Object.entries(opts.newContractsPerMonth) as Array<[PlanId, number]>) contracts[plan] = (contracts[plan] ?? 0) + n;
    }
    const tenants = Object.values(contracts).reduce((s, n) => s + (n ?? 0), 0);
    const products = (Object.entries(contracts) as Array<[PlanId, number]>).reduce((s, [p, n]) => s + n * PLAN_CATALOG[p].maxManagedProducts * fill, 0);
    orderBytes += tenants * workload.ordersPerDay * 30 * c.bytesPerOrder;
    const dbBytes = products * c.bytesPerProduct + orderBytes;
    const jobsPerDay = dailyLoad({ tenants: contracts, workload, syncIntervalMinutes: 5, strategy: "adaptive" }).queueOperations;

    const day = new Date(Date.UTC(2027, m - 1, 1)).toISOString().slice(0, 10);
    dbHist.push({ day, used: dbBytes });
    jobsHist.push({ day, used: jobsPerDay });

    const mrr = monthlyRevenueJpy(contracts);
    const contribution = (Object.entries(contracts) as Array<[PlanId, number]>).reduce((s, [p, n]) => s + n * planEconomicsAtMaxUse(p).contributionJpy, 0);
    const decide = () =>
      scalingDecision({
        readings: [
          { resource: "dbStorage", used: dbBytes, limit: freeTierLimitFor("dbStorage", policy.activeUpgrades), unit: "bytes" },
          { resource: "jobsPerDay", used: jobsPerDay, limit: freeTierLimitFor("jobsPerDay", policy.activeUpgrades), unit: "ops/day" },
        ],
        history: { dbStorage: dbHist, jobsPerDay: jobsHist },
        treasury: treasuryPosition(
          {
            confirmedBankBalanceJpy: bank,
            bankBalanceConfirmedOn: day,
            stripeAvailableJpy: 0,
            // This month's charges are still at Stripe when the governor runs.
            stripePendingJpy: mrr,
            // Tax for this month's collections is set aside out of the bank balance.
            taxableCollectedJpy: 0,
            unpaidBillsJpy: 0,
            upcomingFixedCostsJpy: 0,
          },
          { refundReserveRate: 0.05, chargebackReserveRate: 0.02, maxConfirmationAgeDays: 7, lastMonthGrossJpy: mrr },
          new Date(`${day}T00:00:00Z`),
        ),
        policy,
        monthlyRecurringRevenueJpy: mrr,
        overduePayouts: 0,
        aiCostTodayMilliJpy: 0,
        aiCostDailyAverageMilliJpy: 0,
        usdJpyMarket: null,
      });

    let decision = decide();
    let upgrade: string | null = null;
    if (opts.approveRequests !== false && decision.action.kind === "request_approval") {
      const option = decision.action.option;
      upgrade = option.id;
      policy = {
        ...policy,
        activeUpgrades: [...policy.activeUpgrades, option.id],
        approvedMonthlyBudgetJpy: Math.max(policy.approvedMonthlyBudgetJpy, decision.monthlyInfraCostJpy + option.monthlyCostJpy),
      };
      decision = decide();
    }
    bank += contribution - decision.monthlyInfraCostJpy;
    out.push({
      month: m,
      contracts: { ...contracts },
      mrrJpy: mrr,
      dbFraction: decision.resources.find((r) => r.resource === "dbStorage")!.fraction,
      jobsFraction: decision.resources.find((r) => r.resource === "jobsPerDay")!.fraction,
      action: upgrade ? "request_approval" : decision.action.kind,
      upgrade,
      serviceMode: decision.serviceMode,
      signupsOpen: decision.signupsOpen,
      infraCostJpy: decision.monthlyInfraCostJpy,
      bankJpy: Math.floor(bank),
    });
  }
  return out;
}
