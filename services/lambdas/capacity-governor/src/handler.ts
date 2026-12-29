import {
  DEFAULT_COST_COEFFICIENTS,
  DEFAULT_RESERVE_POLICY,
  EBAY_ORDER_CALLS_PER_DAY,
  PLAN_CATALOG,
  type MemberCounts,
  type ResourceReading,
  type ScalingDecision,
  type ScalingResource,
  type UsagePoint,
  freeTierLimitFor,
  isPlanId,
  scalingDecision,
  treasuryPosition,
} from "@ai-ec/core";
import {
  listListingPhotoCleanup,
  settleListingPhotoCleanup,
  measureCapacityAdmission,
  pruneApiRateCounters,
  pruneCompletedJobs,
  pruneProductChanges,
  type Database,
  auditLog,
  getScalingHistory,
  getScalingPolicy,
  listWorkerEligibleTenants,
  jstDay,
  measureMembers,
  measurePlatformUsage,
  recordScalingSnapshot,
  tenants,
} from "@ai-ec/db";
import {
  hasSubrequestBudget,
  photoPathPrefix,
  supabasePhotoStorage,
  type PhotoStorage,
  createStripeClient,
  getAppCredentials,
  currentEbayCheckStretch,
  getDb,
  recordAuditLog,
  sendEmail,
  type StripeAppCredentials,
} from "@ai-ec/lambda-shared";
import { and, eq, gte, inArray, sql } from "drizzle-orm";

/**
 * Capacity governor (V14.1 収益連動型自動スケーリング), run once a day.
 *
 * Measures what the platform uses, reads the money at Stripe, combines it with the
 * operator's bank confirmation and approved budget, and records the day's decision
 * (scalingDecision in @ai-ec/core). Signup and the AI paths read that decision
 * (getServiceState); inventory and order sync never do, so they always keep running.
 *
 * It spends nothing and changes no customer's plan, limit or price. An upgrade is a request
 * to the operator with instructions: no provider offers an official API for these plan
 * changes today, so `auto_upgrade` cannot come out of the decision (see upgradeOptions).
 */

export interface StripeMoney {
  availableJpy: number;
  pendingJpy: number;
  /** Payouts on their way whose arrival date is more than 2 days past. */
  overduePayouts: number;
  /** Sum of active subscriptions' monthly prices (JPY is zero-decimal in Stripe). */
  monthlyRecurringRevenueJpy: number;
  /** How many subscriptions that sum adds up. */
  chargedContracts: number;
}

const PAYOUT_GRACE_MS = 2 * 86_400_000;

export async function readStripeMoney(now: Date = new Date()): Promise<StripeMoney | null> {
  let creds: StripeAppCredentials;
  try {
    creds = await getAppCredentials<StripeAppCredentials>("stripe");
  } catch {
    return null; // not configured: the decision runs on the operator's numbers alone
  }
  const stripe = createStripeClient(creds);
  const balance = await stripe.balance.retrieve();
  const jpy = (list: Array<{ amount: number; currency: string }>) => list.filter((b) => b.currency === "jpy").reduce((s, b) => s + b.amount, 0);
  const payouts = await stripe.payouts.list({ limit: 50 });
  const overduePayouts = payouts.data.filter(
    (p) => (p.status === "pending" || p.status === "in_transit") && p.arrival_date * 1000 < now.getTime() - PAYOUT_GRACE_MS,
  ).length;
  let mrr = 0;
  let chargedContracts = 0;
  for await (const sub of stripe.subscriptions.list({ status: "active", limit: 100 })) {
    const before = mrr;
    for (const item of sub.items.data) {
      if (item.price.currency !== "jpy" || item.price.recurring?.interval !== "month") continue;
      mrr += (item.price.unit_amount ?? 0) * (item.quantity ?? 1);
    }
    if (mrr > before) chargedContracts += 1;
  }
  return { availableJpy: jpy(balance.available), pendingJpy: jpy(balance.pending), overduePayouts, monthlyRecurringRevenueJpy: mrr, chargedContracts };
}

export interface GovernorDeps {
  readStripe: (now: Date) => Promise<StripeMoney | null>;
  notify: (subject: string, body: string) => Promise<void>;
  /** Remaining-capacity measure (V14.2); measureCapacityAdmission unless replaced in tests. */
  measureAdmission?: typeof measureCapacityAdmission;
  /** STRIPE_READ_TIMEOUT_MS unless replaced in tests. */
  stripeTimeoutMs?: number;
  /** Where new-listing photos wait for BASE (V2 直接出品). Without it the photo cleanup is skipped. */
  photoStorage?: PhotoStorage;
}

export interface GovernorResult {
  takenOn: string;
  decision: ScalingDecision;
  changed: boolean;
  stripe: "ok" | "unavailable" | "error";
  /** Free-plan tenants that are active, trialing or past due. */
  freeTenants: number;
  /** Tenant slots left at plan limits (V14.2). */
  capacity: { standardSlots: number; freeSlots: number };
  /** Finished jobs older than 30 days deleted in this run. */
  prunedJobs: number;
  /** New-listing photo folders removed in this run (abandoned drafts, published leftovers). */
  cleanedListingPhotos: number;
  /** Product changes past each product's kept history deleted in this run (V2 履歴). */
  prunedChanges: number;
}

/**
 * Removes the stored photos nobody will use (V2 直接出品): listings never sent to BASE and left
 * for a week (the listing goes too), and published listings whose photos were not removed at
 * the time. Last in the run and within the request's allowance of outside calls (two per
 * folder), so it never takes calls from the day's decision; what is left waits for tomorrow.
 * One folder failing does not stop the others.
 */
export async function cleanListingPhotos(db: Database, storage: PhotoStorage, now: Date): Promise<number> {
  let cleaned = 0;
  for (const row of await listListingPhotoCleanup(db, now)) {
    if (!hasSubrequestBudget(2)) break;
    try {
      await storage.removeFolder(photoPathPrefix(row.tenantId, row.id));
      await settleListingPhotoCleanup(db, row);
      cleaned += 1;
    } catch (err) {
      console.error("capacity-governor: listing photo cleanup failed", row.id, (err as Error).message);
    }
  }
  return cleaned;
}

/**
 * Free-plan tenants past which the operator is told to plan for a paid tier. At the Free
 * plan's limits a Free tenant costs about 45 Worker requests a day after the polling
 * changes (docs/commerce-os/CAPACITY-WORKERS.md), and the free 500 MB database holds roughly 200 at
 * full use for a year; 100 keeps half of both for paying customers.
 */
export const FREE_TENANT_ALERT_THRESHOLD = 100;
const FREE_TENANT_ALERT_ACTION = "free_tenants_over_threshold";
/** While above the threshold, remind at most this often. */
const FREE_TENANT_ALERT_INTERVAL_DAYS = 7;

async function countFreeTenants(db: Database): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(tenants)
    .where(and(eq(tenants.plan, "free"), inArray(tenants.status, ["active", "trialing", "past_due"])));
  return row?.n ?? 0;
}

/** Tells the operator once a week while Free tenants are at or above the threshold. */
export async function alertOnFreeTenants(
  db: Database,
  notify: GovernorDeps["notify"],
  now: Date,
  threshold = FREE_TENANT_ALERT_THRESHOLD,
): Promise<number> {
  const count = await countFreeTenants(db);
  if (count < threshold) return count;
  const since = new Date(now.getTime() - FREE_TENANT_ALERT_INTERVAL_DAYS * 86_400_000);
  const [recent] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.action, FREE_TENANT_ALERT_ACTION), gte(auditLog.createdAt, since)))
    .limit(1);
  if (recent) return count;

  await recordAuditLog(db, {
    tenantId: null,
    actor: "system:capacity-governor",
    action: FREE_TENANT_ALERT_ACTION,
    entityType: "platform",
    entityId: "free_tenants",
    after: { count, threshold },
  });
  try {
    await notify(
      `[容量管理] フリープラン利用者が${count}人になりました（目安${threshold}人）`,
      [
        `フリープランの利用者が${count}人です（目安${threshold}人）。`,
        "無料枠（Cloudflare 1日10万リクエスト、Supabase 500MB）の半分を有料のお客様用に残す目安を超えました。",
        "有料のお客様がいれば Cloudflare Workers Paid（月$5）や Supabase Pro（月$25）への切り替えを検討してください。",
        "切り替えは自動では行いません。",
      ].join("\n"),
    );
  } catch (err) {
    console.error("capacity-governor: free-tenant notify failed", (err as Error).message);
  }
  return count;
}

/** Below this many Standard-sized slots left, the operator is told (weekly). */
export const LOW_CAPACITY_SLOTS = 3;
const LOW_CAPACITY_ACTION = "capacity_slots_low";

/**
 * Remaining capacity in tenant slots (V14.2): how many more Standard / Free tenants fit at
 * their plan's limits, from every tenant's actual load (the same measure signup admits by).
 * When few Standard slots are left, tells the operator once a week: signups will start to be
 * refused, and paying for more capacity needs real income and an approved budget first.
 */
export async function alertOnLowCapacity(
  db: Database,
  notify: GovernorDeps["notify"],
  now: Date,
  measure: typeof measureCapacityAdmission = measureCapacityAdmission,
): Promise<{ standardSlots: number; freeSlots: number }> {
  const [standard, free] = [await measure(db, "standard"), await measure(db, "free")];
  const result = { standardSlots: standard.slots, freeSlots: free.slots };
  if (standard.slots >= LOW_CAPACITY_SLOTS) return result;
  const since = new Date(now.getTime() - FREE_TENANT_ALERT_INTERVAL_DAYS * 86_400_000);
  const [recent] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.action, LOW_CAPACITY_ACTION), gte(auditLog.createdAt, since)))
    .limit(1);
  if (recent) return result;
  await recordAuditLog(db, {
    tenantId: null,
    actor: "system:capacity-governor",
    action: LOW_CAPACITY_ACTION,
    entityType: "platform",
    entityId: "capacity",
    after: { ...result, limitedBy: standard.limitedBy, headroom: standard.headroom },
  });
  try {
    await notify(
      `[容量管理] 残り容量: スタンダード${standard.slots}社分`,
      [
        `今の無料枠で、あとスタンダード${standard.slots}社分、フリー${free.slots}社分を受け入れられます（上限まで使った場合の見積もり）。`,
        standard.slots === 0
          ? "スタンダードの新規申し込みは、容量が空くか増えるまで受け付けを止めています。"
          : "残りが0になると、新規申し込みの受け付けを自動で止めます。",
        `制約: ${standard.limitedBy === "workerRequests" ? "Cloudflare 1日のリクエスト数" : "Supabase のDB容量"}`,
        "容量を増やす有料化は、実際の入金と承認済み予算の範囲でのみ行ってください（自動では行いません）。",
      ].join("\n"),
    );
  } catch (err) {
    console.error("capacity-governor: low-capacity notify failed", (err as Error).message);
  }
  return result;
}

export const EBAY_CHECKS_WIDENED_ACTION = "ebay_order_checks_widened";

/**
 * With many shops, each one's eBay orders are looked up less often than once a minute, so that
 * all of them stay inside eBay's calls a day (ebayCheckStretch). Tells the operator once a week:
 * only eBay can raise the limit, when asked.
 */
export async function alertOnWidenedEbayChecks(
  db: Database,
  notify: GovernorDeps["notify"],
  now: Date,
  listShops: typeof listWorkerEligibleTenants = listWorkerEligibleTenants,
): Promise<number> {
  const stretch = await currentEbayCheckStretch(db, await listShops(db));
  if (stretch === 1) return stretch;
  const since = new Date(now.getTime() - FREE_TENANT_ALERT_INTERVAL_DAYS * 86_400_000);
  const [recent] = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.action, EBAY_CHECKS_WIDENED_ACTION), gte(auditLog.createdAt, since)))
    .limit(1);
  if (recent) return stretch;
  await recordAuditLog(db, {
    tenantId: null,
    actor: "system:capacity-governor",
    action: EBAY_CHECKS_WIDENED_ACTION,
    entityType: "platform",
    entityId: "capacity",
    after: { stretch },
  });
  try {
    await notify(
      `[容量管理] eBay の注文の確認を ${stretch} 分ごとに広げています`,
      [
        `お店が増えたため、eBay の注文の確認を、有料プランは ${stretch} 分ごと、フリーは ${stretch * 5} 分ごとにしています。BASE の確認は変わりません。`,
        `eBay が受け付ける注文の確認は、全部のお店を合わせて1日 ${EBAY_ORDER_CALLS_PER_DAY.toLocaleString("en-US")} 回までです。超えると、どのお店の売れた商品も分からなくなるため、自動で間隔を広げます。`,
        "間隔が広いほど、eBay で売れた1点ものが BASE でも売れてしまうことが起きやすくなります。",
        "短く戻すには、eBay に上限を上げてもらう申請が必要です(無料): https://developer.ebay.com/grow/application-growth-check",
      ].join("\n"),
    );
  } catch (err) {
    console.error("capacity-governor: widened-checks notify failed", (err as Error).message);
  }
  return stretch;
}

/** Sum of the AI budgets of tenants that can use AI: the platform's AI ceiling this month. */
async function platformAiBudgetJpy(db: Database): Promise<number> {
  const rows = await db
    .select({ plan: tenants.plan, n: sql<number>`count(*)::int` })
    .from(tenants)
    .where(inArray(tenants.status, ["active", "trialing", "past_due"]))
    .groupBy(tenants.plan);
  return rows.reduce((s, r) => s + (isPlanId(r.plan) ? PLAN_CATALOG[r.plan].aiCostBudgetJpyPerMonth : 0) * r.n, 0);
}

function historyOf(snapshots: Array<{ takenOn: string; readings: unknown }>, resource: ScalingResource): UsagePoint[] {
  return snapshots.flatMap((s) => {
    const r = (s.readings as ResourceReading[] | null)?.find?.((x) => x.resource === resource);
    return r ? [{ day: s.takenOn, used: r.used }] : [];
  });
}

const actionKey = (d: ScalingDecision) => `${d.action.kind}|${d.serviceMode}|${d.signupsOpen}`;

/** The day's decision goes on without Stripe's numbers if they have not come by then. */
export const STRIPE_READ_TIMEOUT_MS = 30_000;

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export async function governCapacity(db: Database, deps: GovernorDeps, now: Date = new Date()): Promise<GovernorResult> {
  const takenOn = jstDay(now);
  // Housekeeping first, so it never waits on anything below (STATE.md 58: until 2026-12-18
  // every production run stopped at the Stripe read and never reached the end).
  // Work records nobody reads again: API rate windows older than the day window, and jobs
  // finished more than 30 days ago (orders, dead jobs and the audit log are kept).
  await pruneApiRateCounters(db, now);
  const prunedJobs = await pruneCompletedJobs(db);
  // V2 履歴: each product keeps the changes its page can show (never one still to settle).
  let prunedChanges = 0;
  try {
    prunedChanges = await pruneProductChanges(db);
  } catch (err) {
    console.error("capacity-governor: product change pruning failed", (err as Error).message);
  }

  const policy = await getScalingPolicy(db);
  const usage = await measurePlatformUsage(db, now);

  let stripe: StripeMoney | null = null;
  let stripeStatus: GovernorResult["stripe"] = "ok";
  try {
    stripe = await withTimeout(deps.readStripe(now), deps.stripeTimeoutMs ?? STRIPE_READ_TIMEOUT_MS, "Stripe read");
    if (!stripe) stripeStatus = "unavailable";
  } catch (err) {
    stripeStatus = "error";
    console.error("capacity-governor: Stripe read failed", (err as Error).message);
  }

  const aiBudgetJpy = await platformAiBudgetJpy(db);
  const readings: ResourceReading[] = [
    { resource: "dbStorage", used: usage.dbBytes, limit: freeTierLimitFor("dbStorage", policy.activeUpgrades), unit: "bytes" },
    {
      resource: "jobsPerDay",
      used: usage.jobsYesterday * DEFAULT_COST_COEFFICIENTS.queueOpsPerJob,
      limit: freeTierLimitFor("jobsPerDay", policy.activeUpgrades),
      unit: "queue ops/day",
    },
    { resource: "aiCost", used: usage.aiCostMonthMilliJpy / 1000, limit: aiBudgetJpy, unit: "JPY/month" },
  ];

  const past = await getScalingHistory(db, 30);
  const earlier = past.filter((s) => s.takenOn < takenOn);
  const history = Object.fromEntries(
    (["dbStorage", "jobsPerDay", "aiCost"] as const).map((r) => [
      r,
      [...historyOf(earlier, r), { day: takenOn, used: readings.find((x) => x.resource === r)!.used }],
    ]),
  );

  // AI spend today = month-to-date minus yesterday's month-to-date (same month only).
  const dayOfMonth = now.getUTCDate();
  const prevAi = historyOf(earlier, "aiCost").at(-1);
  const sameMonth = prevAi && prevAi.day.slice(0, 7) === takenOn.slice(0, 7);
  const aiTodayMilli = Math.max(0, usage.aiCostMonthMilliJpy - (sameMonth ? prevAi.used * 1000 : 0));

  const mrr = stripe?.monthlyRecurringRevenueJpy ?? 0;
  const treasury = treasuryPosition(
    {
      confirmedBankBalanceJpy: policy.bankBalanceJpy,
      bankBalanceConfirmedOn: policy.bankBalanceConfirmedOn,
      stripeAvailableJpy: stripe?.availableJpy ?? 0,
      stripePendingJpy: stripe?.pendingJpy ?? 0,
      taxableCollectedJpy: mrr,
      unpaidBillsJpy: policy.unpaidBillsJpy,
      upcomingFixedCostsJpy: policy.upcomingFixedCostsJpy,
    },
    { ...DEFAULT_RESERVE_POLICY, lastMonthGrossJpy: mrr },
    now,
  );

  const decision = scalingDecision({
    readings,
    history,
    treasury,
    policy,
    monthlyRecurringRevenueJpy: mrr,
    overduePayouts: stripe?.overduePayouts ?? 0,
    aiCostTodayMilliJpy: aiTodayMilli,
    aiCostDailyAverageMilliJpy: dayOfMonth > 1 ? (usage.aiCostMonthMilliJpy - aiTodayMilli) / (dayOfMonth - 1) : aiTodayMilli,
    usdJpyMarket: null,
  });

  // Kept with the day so "how many were paying a month ago" can be answered later. The day's
  // decision matters more: it is recorded even when the counts could not be read.
  let members: MemberCounts | undefined;
  try {
    members = {
      ...(await measureMembers(db, now)),
      mrrJpy: stripe?.monthlyRecurringRevenueJpy ?? null,
      chargedContracts: stripe?.chargedContracts ?? null,
    };
  } catch (err) {
    console.error("capacity-governor: member count failed", (err as Error).message);
  }

  const previous = await recordScalingSnapshot(db, takenOn, readings, { ...decision, treasury, ...(members ? { members } : {}) });
  const changed = !previous || actionKey(previous.decision) !== actionKey(decision);
  if (changed) {
    await recordAuditLog(db, {
      tenantId: null,
      actor: "system:capacity-governor",
      action: "scaling_decision_changed",
      entityType: "platform",
      entityId: "scaling",
      before: previous ? { takenOn: previous.takenOn, action: previous.decision.action, serviceMode: previous.decision.serviceMode } : null,
      after: { takenOn, action: decision.action, serviceMode: decision.serviceMode, signupsOpen: decision.signupsOpen, stripe: stripeStatus },
    });
    if (decision.action.kind !== "none" || decision.serviceMode !== "normal" || !decision.signupsOpen) {
      const lines = [
        `判定: ${decision.action.kind}`,
        "detail" in decision.action ? decision.action.detail : "",
        `運用モード: ${decision.serviceMode}${decision.signupsOpen ? "" : `(新規受付停止: ${decision.signupsClosedReason})`}`,
        ...decision.alerts.map((a) => `注意: ${a.detail}`),
        "",
        "管理画面の /ops で詳細の確認と承認ができます。",
      ];
      try {
        await deps.notify(`[容量管理] ${decision.action.kind} / ${decision.serviceMode}`, lines.filter(Boolean).join("\n"));
      } catch (err) {
        console.error("capacity-governor: notify failed", (err as Error).message);
      }
    }
  }
  const freeTenants = await alertOnFreeTenants(db, deps.notify, now);
  const capacity = await alertOnLowCapacity(db, deps.notify, now, deps.measureAdmission);
  await alertOnWidenedEbayChecks(db, deps.notify, now);
  const cleanedListingPhotos = deps.photoStorage ? await cleanListingPhotos(db, deps.photoStorage, now) : 0;
  return { takenOn, decision, changed, stripe: stripeStatus, freeTenants, capacity, prunedJobs, cleanedListingPhotos, prunedChanges };
}

export async function handler(): Promise<GovernorResult> {
  return governCapacity(getDb(), {
    readStripe: readStripeMoney,
    photoStorage: supabasePhotoStorage(),
    notify: async (subject, bodyText) => {
      const to = process.env.OPERATOR_EMAIL;
      if (to) await sendEmail({ to, subject, bodyText });
    },
  });
}
