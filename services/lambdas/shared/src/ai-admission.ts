import { type AIModelClient, createAIModelClient, createPoolClient, type ModelQuotaStore } from "@ai-ec/ai";
import {
  AI_PROCESSING_CEILING,
  AI_TRANSLATION_CEILING,
  aiCallCostMilliJpy,
  type AiBillingMode,
  aiSettledMilliJpy,
  type AiTaskKind,
  GEMINI_FREE_POOL,
  GEMINI_PAID_FALLBACK_MODEL,
  getPlanLimits,
  type TokenUsage,
} from "@ai-ec/core";
import {
  type AiAdmissionResult,
  type AiReservation,
  type Database,
  markAiPoolSpent,
  releaseAiPoolRequest,
  releaseAiProcessing,
  settleAiProcessing,
  takeAiPoolRequest,
  tryReserveAiProcessing,
} from "@ai-ec/db";

/**
 * The one entry point every AI product processing goes through (ai-generate-worker and the
 * admin-api AI routes): plan limits come from the Pricing Registry, the worst-case cost of
 * the configured model is reserved against the plan's monthly AI budget, and the measured
 * cost replaces it afterwards (V12 §6, §8).
 */

export interface AiEnv {
  AI_PROVIDER?: string;
  GEMINI_MODEL?: string;
  OPENAI_MODEL?: string;
  /** "free" only when the configured provider account is a no-charge tier whose terms allow
   *  this use. Anything else (including unset) is treated as billed, the safe default. */
  AI_PROVIDER_BILLING?: string;
  /** Key of the free-tier Gemini project the model pool runs on. */
  GEMINI_API_KEY?: string;
  /** Optional key of a separate prepaid Gemini project: contracts in good standing only (mayUsePaidAi), and only once the
   *  free pool is spent for the day. Unset = AI waits for the daily reset instead. */
  GEMINI_PAID_API_KEY?: string;
}

/** Whose AI work it is, as getTenantBillingStatus reads it (undefined: treated as Standard). */
export type AiCustomer = { plan: string; status: string; stripeSubscriptionId: string | null } | undefined;

const planOf = (customer: AiCustomer): string => customer?.plan ?? "standard";

/**
 * Paid AI is bought with what customers pay, so only a contract in good standing reaches it: not
 * the Free plan, not a free trial (it can be started again and again without a card), not a
 * payment that failed. Everyone else keeps the free pool and waits for its reset.
 */
export function mayUsePaidAi(customer: AiCustomer): boolean {
  return customer !== undefined && customer.plan !== "free" && customer.status === "active" && Boolean(customer.stripeSubscriptionId);
}

const usesPool = (env: AiEnv) => env.AI_PROVIDER !== "openai";

/**
 * The most one call can be billed for this plan: nothing when every model it may reach is
 * on the free tier; otherwise the worst case of the billed models it may reach. A Gemma
 * model has no registered price and counts at the highest known rate.
 */
function worstCaseMilliJpy(customer: AiCustomer, env: AiEnv, ceiling: TokenUsage): number {
  if (!usesPool(env)) return aiBillingMode(env) === "free" ? 0 : aiCallCostMilliJpy(configuredAiModel(env), ceiling);
  const costs = [0];
  if (aiBillingMode(env) !== "free") costs.push(...GEMINI_FREE_POOL.map((q) => aiCallCostMilliJpy(q.model, ceiling)));
  if (mayUsePaidAi(customer) && env.GEMINI_PAID_API_KEY) costs.push(aiCallCostMilliJpy(GEMINI_PAID_FALLBACK_MODEL, ceiling));
  return Math.max(...costs);
}

/** The database side of the model pool's daily counts. */
export function aiPoolStore(db: Database): ModelQuotaStore {
  return {
    take: (model, plan) => takeAiPoolRequest(db, model, plan),
    release: (model, plan) => releaseAiPoolRequest(db, model, plan),
    markSpent: (model, scope) => markAiPoolSpent(db, model, scope),
  };
}

/**
 * The AI client for one tenant's work: the Gemini free-tier pool (photos or text), or
 * OpenAI when AI_PROVIDER=openai. Throws when no key is configured. `freeOnly`: for help that
 * is not worth a billed call -- never holds the paid key, and refuses a billed provider.
 */
export function createPlatformAiClient(db: Database, env: AiEnv & { OPENAI_API_KEY?: string }, customer: AiCustomer, kind: AiTaskKind, opts: { freeOnly?: boolean } = {}): AIModelClient {
  if (opts.freeOnly && aiBillingMode(env) !== "free") throw new Error("no free AI is configured");
  if (!usesPool(env)) return createAIModelClient(env);
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required for AI");
  return createPoolClient({
    kind,
    plan: planOf(customer),
    freeKey: env.GEMINI_API_KEY,
    freeKeyBilling: aiBillingMode(env),
    // Who may not spend money on AI never even holds the paid key.
    paidKey: opts.freeOnly || !mayUsePaidAi(customer) ? undefined : env.GEMINI_PAID_API_KEY,
    store: aiPoolStore(db),
  });
}

export function aiBillingMode(env: AiEnv): AiBillingMode {
  return env.AI_PROVIDER_BILLING === "free" ? "free" : "paid";
}

/** Model the configured client will call -- must mirror createAIModelClient's defaults. */
export function configuredAiModel(env: AiEnv): string {
  return env.AI_PROVIDER === "openai" ? (env.OPENAI_MODEL ?? "gpt-4o-mini") : (env.GEMINI_MODEL ?? "gemini-3.1-flash-lite");
}

export async function admitAiProcessing(
  db: Database,
  tenantId: string,
  customer: AiCustomer,
  env: AiEnv,
  now: Date = new Date(),
): Promise<AiAdmissionResult> {
  const limits = getPlanLimits(planOf(customer));
  return tryReserveAiProcessing(
    db,
    tenantId,
    {
      monthlyLimit: limits.maxAiGenerationsPerMonth,
      dailyLimit: limits.maxAiGenerationsPerDay,
      budgetMilliJpy: limits.aiCostBudgetMilliJpyPerMonth,
      reserveMilliJpy: worstCaseMilliJpy(customer, env, AI_PROCESSING_CEILING),
    },
    now,
  );
}

/** Settle a successful processing with the calls it actually made. */
export async function settleAiCalls(
  db: Database,
  reservation: AiReservation,
  calls: Array<{ model: string; usage: TokenUsage | null; billing?: AiBillingMode }>,
  env: AiEnv,
): Promise<number> {
  const billing = aiBillingMode(env);
  const actual = calls.reduce((sum, c) => sum + aiSettledMilliJpy(c.model, c.billing ?? billing, c.usage), 0);
  await settleAiProcessing(db, reservation, actual);
  return actual;
}

export { releaseAiProcessing };

/** Japanese message shown to the tenant for each refusal reason. */
export function aiRefusalMessage(reason: "monthly_limit" | "daily_limit" | "cost_budget"): string {
  switch (reason) {
    case "daily_limit":
      return "本日のAI処理件数が上限に達しました。明日(日本時間0時)以降に自動で再開します。";
    case "monthly_limit":
      return "今月のAI処理件数が上限に達しました。来月1日に自動で再開します。上位プランへの変更で上限を増やせます。";
    case "cost_budget":
      return "今月のAIの利用上限に達しました。来月1日に自動で再開します。在庫・注文の同期は止まりません。";
  }
}

/** Shown when today's free AI quota is used up: AI resumes by itself at the reset. */
export function aiCapacityMessage(retryAt: Date): string {
  const jst = new Date(retryAt.getTime() + 9 * 3_600_000);
  const hhmm = `${jst.getUTCHours()}:${String(jst.getUTCMinutes()).padStart(2, "0")}`;
  return `本日の無料AI枠を使い切りました。日本時間${hhmm}に自動で再開します。在庫・注文の同期は止まりません。`;
}

/**
 * V16: a phrase-translation call. Same limits and budget as any AI processing, but the
 * reservation is sized to the translation's own small ceiling (AI_TRANSLATION_CEILING), not
 * a full listing's -- so a tenant near its budget can still have a few words translated.
 */
export async function admitAiTranslation(db: Database, tenantId: string, customer: AiCustomer, env: AiEnv, now: Date = new Date()): Promise<AiAdmissionResult> {
  const limits = getPlanLimits(planOf(customer));
  return tryReserveAiProcessing(
    db,
    tenantId,
    {
      monthlyLimit: limits.maxAiGenerationsPerMonth,
      dailyLimit: limits.maxAiGenerationsPerDay,
      budgetMilliJpy: limits.aiCostBudgetMilliJpyPerMonth,
      reserveMilliJpy: worstCaseMilliJpy(customer, env, AI_TRANSLATION_CEILING),
    },
    now,
  );
}

/** Settles a translation call; a call with no reported usage keeps the translation reservation. */
export async function settleAiTranslation(
  db: Database,
  reservation: AiReservation,
  calls: Array<{ model: string; usage: TokenUsage | null; billing?: AiBillingMode }>,
  env: AiEnv,
): Promise<number> {
  const billing = aiBillingMode(env);
  const actual = calls.reduce((sum, c) => {
    const b = c.billing ?? billing;
    return sum + (b === "free" ? 0 : c.usage ? aiSettledMilliJpy(c.model, b, c.usage) : aiCallCostMilliJpy(c.model, AI_TRANSLATION_CEILING));
  }, 0);
  await settleAiProcessing(db, reservation, actual);
  return actual;
}
