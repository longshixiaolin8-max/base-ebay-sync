import {
  AI_TRANSLATION_CEILING,
  aiCallCostMilliJpy,
  type AiBillingMode,
  aiReservationMilliJpy,
  aiSettledMilliJpy,
  getPlanLimits,
  type TokenUsage,
} from "@ai-ec/core";
import {
  type AiAdmissionResult,
  type AiReservation,
  type Database,
  releaseAiProcessing,
  settleAiProcessing,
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
  plan: string,
  env: AiEnv,
  now: Date = new Date(),
): Promise<AiAdmissionResult> {
  const limits = getPlanLimits(plan);
  return tryReserveAiProcessing(
    db,
    tenantId,
    {
      monthlyLimit: limits.maxAiGenerationsPerMonth,
      dailyLimit: limits.maxAiGenerationsPerDay,
      budgetMilliJpy: limits.aiCostBudgetMilliJpyPerMonth,
      reserveMilliJpy: aiReservationMilliJpy(configuredAiModel(env), aiBillingMode(env)),
    },
    now,
  );
}

/** Settle a successful processing with the calls it actually made. */
export async function settleAiCalls(
  db: Database,
  reservation: AiReservation,
  calls: Array<{ model: string; usage: TokenUsage | null }>,
  env: AiEnv,
): Promise<number> {
  const billing = aiBillingMode(env);
  const actual = calls.reduce((sum, c) => sum + aiSettledMilliJpy(c.model, billing, c.usage), 0);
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
      return "今月のAI利用枠(原価予算)に達しました。来月1日に自動で再開します。在庫・注文の同期は止まりません。";
  }
}

/**
 * V16: a phrase-translation call. Same limits and budget as any AI processing, but the
 * reservation is sized to the translation's own small ceiling (AI_TRANSLATION_CEILING), not
 * a full listing's -- so a tenant near its budget can still have a few words translated.
 */
export async function admitAiTranslation(db: Database, tenantId: string, plan: string, env: AiEnv, now: Date = new Date()): Promise<AiAdmissionResult> {
  const limits = getPlanLimits(plan);
  return tryReserveAiProcessing(
    db,
    tenantId,
    {
      monthlyLimit: limits.maxAiGenerationsPerMonth,
      dailyLimit: limits.maxAiGenerationsPerDay,
      budgetMilliJpy: limits.aiCostBudgetMilliJpyPerMonth,
      reserveMilliJpy: aiBillingMode(env) === "free" ? 0 : aiCallCostMilliJpy(configuredAiModel(env), AI_TRANSLATION_CEILING),
    },
    now,
  );
}

/** Settles a translation call; a call with no reported usage keeps the translation reservation. */
export async function settleAiTranslation(
  db: Database,
  reservation: AiReservation,
  calls: Array<{ model: string; usage: TokenUsage | null }>,
  env: AiEnv,
): Promise<number> {
  const billing = aiBillingMode(env);
  const actual = calls.reduce(
    (sum, c) => sum + (billing === "free" ? 0 : c.usage ? aiSettledMilliJpy(c.model, billing, c.usage) : aiCallCostMilliJpy(c.model, AI_TRANSLATION_CEILING)),
    0,
  );
  await settleAiProcessing(db, reservation, actual);
  return actual;
}
