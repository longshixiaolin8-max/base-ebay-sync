import { type AiTaskKind, freePoolOrder, GEMINI_PAID_FALLBACK_MODEL, nextPacificDayStart } from "@ai-ec/core";
import {
  type AIModelClient,
  GeminiCompatClient,
  type MeteredResult,
  type ModelPrompt,
  ModelRateLimitError,
  ModelUnavailableError,
} from "./model-client.js";

/**
 * Counts each pool model's requests per day and remembers which ones the provider said are
 * busy, so the router skips them without calling. Backed by the database in production
 * (services/lambdas/shared ai-pool.ts); a map in tests.
 */
export interface ModelQuotaStore {
  /** Takes one of today's requests of `model` for `plan`: "day" when the model's daily
   *  quota (or the Free plan's share of it) is spent, "busy" when it refused this minute. */
  take(model: string, plan: string): Promise<"ok" | "day" | "busy">;
  /** Gives back a request that never reached the model (provider overloaded or unreachable). */
  release(model: string, plan: string): Promise<void>;
  /** The provider answered 429: spent for the day, or busy for the rest of this minute. */
  markSpent(model: string, scope: "minute" | "day"): Promise<void>;
}

/** No model can take the call now. `retryAt` is when to try again. */
export class AiCapacityError extends Error {
  constructor(
    readonly reason: "busy" | "free_pool_spent",
    readonly retryAt: Date,
  ) {
    super(reason === "busy" ? "every AI model is busy this minute" : "today's free AI quota is used up");
    this.name = "AiCapacityError";
  }
}

export interface PoolClientOptions {
  kind: AiTaskKind;
  plan: string;
  /** Key of the free-tier project (no billing account). */
  freeKey: string;
  /** How the free key's project bills: "free" unless the operator says otherwise. */
  freeKeyBilling: "free" | "paid";
  /** Key of a separate prepaid project. Used only by paying plans, only when the whole free
   *  pool is spent for the day; absent = never billed. */
  paidKey?: string;
  store: ModelQuotaStore;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

/**
 * The one AI client the platform uses for Gemini: each call goes to the first model of the
 * free pool that still has quota (Flash-Lite first, Gemma behind it), moving on when a model
 * is spent, busy or overloaded. The Free plan never reaches a billed key; a paying plan does
 * only when every free model is spent for the day and a paid key is configured, and its AI
 * budget (reserved before the call) bounds that spend.
 */
export function createPoolClient(opts: PoolClientOptions): AIModelClient {
  const now = opts.now ?? (() => new Date());
  const call = (model: string, key: string, billing: "free" | "paid", prompt: ModelPrompt) =>
    new GeminiCompatClient({ apiKey: key, model, billing, fetchImpl: opts.fetchImpl }).generateJsonMetered(prompt);

  async function generateJsonMetered(prompt: ModelPrompt): Promise<MeteredResult> {
    let allSpentForDay = true;
    for (const quota of freePoolOrder(opts.kind)) {
      const taken = await opts.store.take(quota.model, opts.plan);
      if (taken !== "ok") {
        if (taken === "busy") allSpentForDay = false;
        continue;
      }
      try {
        return await call(quota.model, opts.freeKey, opts.freeKeyBilling, prompt);
      } catch (err) {
        if (err instanceof ModelRateLimitError) {
          // A minute (or unnamed) limit clears soon; only a "per day" answer spends the model.
          await opts.store.markSpent(quota.model, err.scope === "day" ? "day" : "minute");
          if (err.scope !== "day") allSpentForDay = false;
          continue;
        }
        if (err instanceof ModelUnavailableError) {
          await opts.store.release(quota.model, opts.plan);
          allSpentForDay = false;
          continue;
        }
        throw err;
      }
    }
    if (!allSpentForDay) throw new AiCapacityError("busy", new Date(now().getTime() + 60_000));
    if (opts.plan !== "free" && opts.paidKey) return call(GEMINI_PAID_FALLBACK_MODEL, opts.paidKey, "paid", prompt);
    throw new AiCapacityError("free_pool_spent", nextPacificDayStart(now()));
  }

  return {
    generateJsonMetered,
    async generateJson(prompt) {
      return (await generateJsonMetered(prompt)).data;
    },
  };
}
