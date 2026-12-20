/**
 * The client-side routing gate (billing / onboarding) used to cost two API calls in a row
 * before every page could even start loading its own data. The answer rarely changes, so a
 * passed check is remembered briefly per signed-in user. This only skips *waiting*: the
 * server still enforces billing on every request (admin-api's own gate), and a stale
 * answer is re-checked in the background, redirecting if it no longer holds.
 */

export type BillingStatus = "trialing" | "trial_expired" | "pending_payment" | "active" | "past_due" | "canceled_grace" | "canceled";

export type GateDecision = "ok" | "billing" | "onboarding";

/** Below this age the remembered pass is used without asking again. */
export const GATE_FRESH_MS = 60_000;
/** Below this age the page opens at once and the check runs in the background. */
export const GATE_STALE_MS = 30 * 60_000;

const KEY_PREFIX = "gate:v1:";

/**
 * Billing that can't be read fails open; onboarding is only enforced once billing is
 * confirmed usable, never on the onboarding page itself, and only while no sales channel
 * (BASE or eBay) is connected yet.
 */
export function decideGate(
  billing: BillingStatus | null,
  oauth: { base: boolean; ebay: boolean } | null,
  opts: { onOnboardingPage: boolean },
): { decision: GateDecision; cacheable: boolean } {
  if (billing !== null) {
    const usable = billing === "active" || billing === "trialing";
    if (!usable && billing !== "canceled_grace") return { decision: "billing", cacheable: false };
    // BASE and eBay are independent channels: a seller who uses only one of them is fully
    // set up once that one is connected. Onboarding is only forced while neither is.
    const anyChannel = !!oauth?.base || !!oauth?.ebay;
    if (usable && !opts.onOnboardingPage && oauth && !anyChannel) return { decision: "onboarding", cacheable: false };
    // Only a confirmed pass is remembered: usable billing and at least one channel connected.
    return { decision: "ok", cacheable: usable && anyChannel };
  }
  return { decision: "ok", cacheable: false };
}

export type GateFreshness = "fresh" | "stale" | "none";

export function readGatePass(storage: Pick<Storage, "getItem"> | undefined, userId: string, now: number): GateFreshness {
  try {
    const raw = storage?.getItem(KEY_PREFIX + userId);
    if (!raw) return "none";
    const at = Number((JSON.parse(raw) as { at?: unknown }).at);
    if (!Number.isFinite(at) || at > now) return "none";
    const age = now - at;
    return age < GATE_FRESH_MS ? "fresh" : age < GATE_STALE_MS ? "stale" : "none";
  } catch {
    return "none";
  }
}

export function writeGatePass(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, userId: string, now: number, passed: boolean): void {
  try {
    if (passed) storage?.setItem(KEY_PREFIX + userId, JSON.stringify({ at: now }));
    else storage?.removeItem(KEY_PREFIX + userId);
  } catch {
    // Storage full or blocked: the gate simply asks every time, as before.
  }
}
