import { z } from "zod";
import { DEFAULT_USD_JPY, PLATFORM_FREE_TIER, PLATFORM_PAID_TIER, STRIPE_FEE } from "./provider-pricing.js";
import type { TreasuryPosition } from "./treasury.js";

/**
 * Revenue-linked scaling (V14.1). Decides, from measured usage and the treasury, whether the
 * platform can stay on free tiers, should prepare a paid upgrade, needs one now, or must
 * protect existing customers because the money isn't there.
 *
 * Pure functions, reusing treasury.ts (what money is spendable) and provider-pricing.ts
 * (what the free and paid tiers are). It never spends and never changes a customer's limits
 * or prices: an upgrade is only "auto" when the operator pre-approved that spend AND the
 * provider offers an official API for it -- otherwise it is a request with instructions.
 */

export const WATCH_FRACTION = 0.7;
export const UPGRADE_FRACTION = 0.9;
/** An upgrade is needed when the forecast reaches the limit within this many days. */
export const UPGRADE_LEAD_DAYS = 14;
/** At 70%, the forecast window shown to the operator. */
export const WATCH_LEAD_DAYS = 30;

export type ScalingResource = "dbStorage" | "aiCost" | "jobsPerDay";

export interface ResourceReading {
  resource: ScalingResource;
  used: number;
  /** The ceiling of the tier currently in use (free tier, or the approved AI budget). */
  limit: number;
  unit: string;
}

export interface UsagePoint {
  /** YYYY-MM-DD */
  day: string;
  used: number;
}

/**
 * Days until `used` reaches `target`, from a least-squares line through the history (one
 * point per day). Null when there is no growth to project (fewer than 2 points, flat or
 * shrinking). 0 when already there.
 */
export function forecastDaysTo(history: UsagePoint[], target: number): number | null {
  const pts = history.map((p) => ({ x: Date.parse(`${p.day}T00:00:00Z`) / 86_400_000, y: p.used })).sort((a, b) => a.x - b.x);
  const last = pts[pts.length - 1];
  if (!last) return null;
  if (last.y >= target) return 0;
  if (pts.length < 2) return null;
  const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const my = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const sxx = pts.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  if (sxx === 0) return null;
  const slope = pts.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx;
  if (!(slope > 0)) return null;
  return Math.ceil((target - last.y) / slope);
}

/** Operator-set inputs (V14.1): what has been approved, and the bank facts the API can't read. */
export const ScalingPolicy = z
  .object({
    /** Total monthly infrastructure spend the operator approved (yen). 0 = stay free. */
    approvedMonthlyBudgetJpy: z.number().int().min(0).default(0),
    /** Lets an upgrade run without asking, only within the cap below and only where the
     *  provider has an official API for it. Off by default. */
    autoUpgradePreapproved: z.boolean().default(false),
    maxAutoUpgradeJpyPerMonth: z.number().int().min(0).default(0),
    /** Months of the upgrade's cost that must already be in the bank (after reserves). */
    requiredRunwayMonths: z.number().min(1).max(24).default(3),
    bankBalanceJpy: z.number().int().default(0),
    bankBalanceConfirmedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
    unpaidBillsJpy: z.number().int().min(0).default(0),
    upcomingFixedCostsJpy: z.number().int().min(0).default(0),
    /** Paid tiers already in use (so their cost is counted and their limits apply). */
    activeUpgrades: z.array(z.enum(["supabase_pro", "cloudflare_workers_paid"])).default([]),
  })
  .strict();
export type ScalingPolicy = z.infer<typeof ScalingPolicy>;
export const DEFAULT_SCALING_POLICY: ScalingPolicy = ScalingPolicy.parse({});

export type UpgradeId = "supabase_pro" | "cloudflare_workers_paid";

export interface UpgradeOption {
  id: UpgradeId;
  covers: ScalingResource[];
  monthlyCostJpy: number;
  /** True only where a provider's official API/CLI can change the plan. Neither can today
   *  (plan changes are dashboard-only, unverified from this environment), so every upgrade
   *  is a request with instructions. */
  automatable: boolean;
  instructions: string;
}

export function upgradeOptions(usdJpy: number = DEFAULT_USD_JPY.value): UpgradeOption[] {
  return [
    {
      id: "supabase_pro",
      covers: ["dbStorage"],
      monthlyCostJpy: Math.ceil(PLATFORM_PAID_TIER.supabaseProUsdPerMonth.value * usdJpy),
      automatable: false,
      instructions: "Supabase ダッシュボード › Organization › Billing で Pro プランに変更し、完了後に「有料化済み」に supabase_pro を追加してください",
    },
    {
      id: "cloudflare_workers_paid",
      covers: ["jobsPerDay"],
      monthlyCostJpy: Math.ceil(PLATFORM_PAID_TIER.cloudflareWorkersPaidUsdPerMonth.value * usdJpy),
      automatable: false,
      instructions: "Cloudflare ダッシュボード › Workers & Pages › Plans で Workers Paid に変更し、完了後に「有料化済み」に cloudflare_workers_paid を追加してください",
    },
  ];
}

/** Free-tier ceilings the readings are measured against. jobsPerDay uses the Queues free
 *  operations as the closest proxy for the target stack. */
export function freeTierLimitFor(resource: Exclude<ScalingResource, "aiCost">, active: UpgradeId[]): number {
  if (resource === "dbStorage") {
    return active.includes("supabase_pro") ? PLATFORM_PAID_TIER.supabaseProIncludedDbBytes.value : PLATFORM_FREE_TIER.supabaseDbBytes.value;
  }
  return active.includes("cloudflare_workers_paid")
    ? PLATFORM_PAID_TIER.cloudflareQueuesPaidIncludedOpsPerMonth.value / 30
    : PLATFORM_FREE_TIER.cloudflareQueuesOpsPerDay.value;
}

export interface ScalingInputs {
  readings: ResourceReading[];
  history: Partial<Record<ScalingResource, UsagePoint[]>>;
  treasury: TreasuryPosition;
  policy: ScalingPolicy;
  /** Monthly recurring revenue from active subscriptions (tax-inclusive, yen). */
  monthlyRecurringRevenueJpy: number;
  /** Payouts past their arrival date that haven't landed. */
  overduePayouts: number;
  /** AI spend today and the trailing daily average (milli-yen), for anomaly detection. */
  aiCostTodayMilliJpy: number;
  aiCostDailyAverageMilliJpy: number;
  /** Market USD/JPY when known; compared with the planning rate. */
  usdJpyMarket: number | null;
  usdJpyPlanning?: number;
}

export type ResourceStatus = "ok" | "watch" | "upgrade";

export interface ResourceAssessment {
  resource: ScalingResource;
  fraction: number;
  status: ResourceStatus;
  daysToWatch: number | null;
  daysToLimit: number | null;
}

export type ScalingAction =
  | { kind: "none" }
  | { kind: "prepare"; resources: ScalingResource[]; detail: string }
  | { kind: "request_approval"; option: UpgradeOption; detail: string }
  | { kind: "auto_upgrade"; option: UpgradeOption; detail: string }
  | { kind: "insufficient_funds"; option: UpgradeOption | null; shortfallJpy: number; detail: string };

export type ScalingAlertKind = "fx" | "usage_anomaly" | "payout_delay" | "deficit" | "budget_exceeded" | "stale_treasury" | "ai_budget";

export interface ScalingDecision {
  resources: ResourceAssessment[];
  action: ScalingAction;
  /** "protect": refuse new signups and pause non-critical paid work; existing customers'
   *  inventory and order sync always keep running. Customer limits are never changed. */
  serviceMode: "normal" | "protect";
  protectReasons: string[];
  /** False while any infrastructure resource is at or above UPGRADE_FRACTION of its current
   *  tier (an upgrade is pending), or in protect mode: existing customers keep their service,
   *  new contracts wait (V12 §16 admission control). */
  signupsOpen: boolean;
  signupsClosedReason: string | null;
  alerts: Array<{ kind: ScalingAlertKind; detail: string }>;
  monthlyInfraCostJpy: number;
  /** Revenue after Stripe fees and consumption tax, minus infrastructure. */
  monthlyMarginJpy: number;
}

const yen = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;

export function scalingDecision(input: ScalingInputs): ScalingDecision {
  const usdJpy = input.usdJpyPlanning ?? DEFAULT_USD_JPY.value;
  const options = upgradeOptions(usdJpy);
  const policy = input.policy;
  const monthlyInfraCostJpy = options.filter((o) => policy.activeUpgrades.includes(o.id)).reduce((s, o) => s + o.monthlyCostJpy, 0);
  const netRevenue = (input.monthlyRecurringRevenueJpy / 1.1) * (1 - STRIPE_FEE.domesticCardPercent.value / 100);
  const monthlyMarginJpy = Math.floor(netRevenue - monthlyInfraCostJpy);

  const resources: ResourceAssessment[] = input.readings.map((r) => {
    const fraction = r.limit > 0 ? r.used / r.limit : r.used > 0 ? Infinity : 0;
    const hist = input.history[r.resource] ?? [];
    // A zero limit (e.g. no AI budget yet because there are no paying tenants) has nothing
    // to forecast towards: unused it is fine, any use at all is over it.
    const daysToWatch = r.limit > 0 ? forecastDaysTo(hist, r.limit * WATCH_FRACTION) : null;
    const daysToLimit = r.limit > 0 ? forecastDaysTo(hist, r.limit) : null;
    const status: ResourceStatus =
      fraction >= UPGRADE_FRACTION || (daysToLimit !== null && daysToLimit <= UPGRADE_LEAD_DAYS)
        ? "upgrade"
        : fraction >= WATCH_FRACTION || (daysToWatch !== null && daysToWatch <= WATCH_LEAD_DAYS)
          ? "watch"
          : "ok";
    return { resource: r.resource, fraction, status, daysToWatch, daysToLimit };
  });

  const alerts: ScalingDecision["alerts"] = [];
  const protectReasons: string[] = [];
  if (input.treasury.stale) alerts.push({ kind: "stale_treasury", detail: "銀行残高が未確認、または7日以上前の確認です" });
  if (input.usdJpyMarket !== null && input.usdJpyMarket > usdJpy) {
    alerts.push({ kind: "fx", detail: `為替 ${input.usdJpyMarket}円/$ が計画レート ${usdJpy}円/$ を超えています。ドル建て原価が見込みより高くなります` });
  }
  if (input.aiCostTodayMilliJpy > 3 * input.aiCostDailyAverageMilliJpy && input.aiCostTodayMilliJpy > 100_000) {
    alerts.push({
      kind: "usage_anomaly",
      detail: `本日のAI原価 ${yen(input.aiCostTodayMilliJpy / 1000)} が直近の1日平均 ${yen(input.aiCostDailyAverageMilliJpy / 1000)} の3倍を超えています`,
    });
  }
  if (input.overduePayouts > 0) alerts.push({ kind: "payout_delay", detail: `入金予定日を過ぎた Stripe の振込が ${input.overduePayouts} 件あります` });
  if (monthlyInfraCostJpy > 0 && monthlyMarginJpy < 0) {
    alerts.push({ kind: "deficit", detail: `月間の収益(手数料・税抜き)がインフラ費 ${yen(monthlyInfraCostJpy)} を下回っています` });
  }
  if (monthlyInfraCostJpy > policy.approvedMonthlyBudgetJpy) {
    alerts.push({ kind: "budget_exceeded", detail: `インフラ費 ${yen(monthlyInfraCostJpy)} が承認済み予算 ${yen(policy.approvedMonthlyBudgetJpy)} を超えています` });
    protectReasons.push("承認済み予算の超過");
  }
  const ai = resources.find((r) => r.resource === "aiCost");
  if (ai && ai.status !== "ok") {
    alerts.push({ kind: "ai_budget", detail: `今月のAI原価がAI予算の ${Math.round(ai.fraction * 100)}% です(プランごとのAI上限は各契約の範囲内で守られます)` });
  }
  // Refunds and chargebacks are taken from the Stripe balance first, so money in transit
  // counts against the reserves here -- otherwise day one (¥0 in the bank, the first
  // charges still at Stripe) would already read as a shortfall. Spending on an upgrade
  // still needs banked money (below).
  if (input.treasury.availableFundsJpy + input.treasury.inTransitJpy < 0) {
    protectReasons.push(`利用可能資金が不足しています(${yen(input.treasury.availableFundsJpy + input.treasury.inTransitJpy)})`);
  }

  // AI cost is bounded per contract by each plan's own budget (tryReserveAiProcessing), so
  // an infrastructure upgrade never applies to it: it only raises alerts above.
  const infra = resources.filter((r) => r.resource !== "aiCost");
  const needs = infra.filter((r) => r.status === "upgrade");
  const watching = infra.filter((r) => r.status === "watch");

  let action: ScalingAction = { kind: "none" };
  if (needs.length > 0) {
    const option =
      options.find((o) => !policy.activeUpgrades.includes(o.id) && needs.every((n) => o.covers.includes(n.resource))) ??
      options.find((o) => !policy.activeUpgrades.includes(o.id) && needs.some((n) => o.covers.includes(n.resource))) ??
      null;
    const names = needs.map((n) => n.resource).join(", ");
    if (!option) {
      action = { kind: "insufficient_funds", option: null, shortfallJpy: 0, detail: `${names} は有料プランの上限にも近づいています。上位プランの検討が必要です` };
      protectReasons.push(`${names} が上限に近く、追加の有料化手段がありません`);
    } else {
      const required = option.monthlyCostJpy * policy.requiredRunwayMonths;
      const shortfall = Math.max(0, required - input.treasury.availableFundsJpy);
      const revenueCovers = netRevenue >= monthlyInfraCostJpy + option.monthlyCostJpy;
      if (input.treasury.stale || shortfall > 0 || !revenueCovers) {
        const why = input.treasury.stale
          ? "銀行残高の確認が古いため支出を判断できません"
          : shortfall > 0
            ? `${policy.requiredRunwayMonths}か月分 ${yen(required)} に対し、利用可能資金は ${yen(input.treasury.availableFundsJpy)} です`
            : `月間の収益(手数料・税抜き ${yen(netRevenue)})で月額 ${yen(option.monthlyCostJpy)} を賄えません`;
        action = { kind: "insufficient_funds", option, shortfallJpy: shortfall, detail: `${names} の有料化(${option.id})が必要ですが、${why}` };
        protectReasons.push(`${names} が上限に近く、有料化の資金がありません`);
      } else {
        const withinBudget = monthlyInfraCostJpy + option.monthlyCostJpy <= policy.approvedMonthlyBudgetJpy;
        const autoOk = withinBudget && policy.autoUpgradePreapproved && option.automatable && option.monthlyCostJpy <= policy.maxAutoUpgradeJpyPerMonth;
        const detail = `${names} が上限に近づいています。${option.id}(月額 ${yen(option.monthlyCostJpy)})で対応できます`;
        action = autoOk
          ? { kind: "auto_upgrade", option, detail }
          : {
              kind: "request_approval",
              option,
              detail: `${detail}。${withinBudget ? "" : `承認済み予算 ${yen(policy.approvedMonthlyBudgetJpy)} を超えるため、予算の承認が必要です。`}${option.instructions}`,
            };
      }
    }
  } else if (watching.length > 0) {
    const lines = watching.map(
      (w) => `${w.resource}: ${Math.round(w.fraction * 100)}%${w.daysToLimit !== null ? `、このままだと約${w.daysToLimit}日で上限` : ""}`,
    );
    action = { kind: "prepare", resources: watching.map((w) => w.resource), detail: `無料枠の70%付近です(${lines.join(" / ")})。有料化の費用と収益を確認してください` };
  }

  const full = infra.filter((r) => r.fraction >= UPGRADE_FRACTION);
  const serviceMode = protectReasons.length > 0 ? "protect" : "normal";
  const signupsClosedReason =
    serviceMode === "protect"
      ? protectReasons.join(" / ")
      : full.length > 0
        ? `${full.map((r) => `${r.resource} ${Math.round(r.fraction * 100)}%`).join("、")}: 現在の契約者を守るため、容量を増やすまで新規受付を止めています`
        : null;

  return {
    resources,
    action,
    serviceMode,
    protectReasons,
    signupsOpen: signupsClosedReason === null,
    signupsClosedReason,
    alerts,
    monthlyInfraCostJpy,
    monthlyMarginJpy,
  };
}
