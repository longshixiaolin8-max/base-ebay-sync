/**
 * The operator's business numbers, from one count of members a day (capacity-governor).
 *
 * The tenants table only knows how things are today: a shop that comes back loses its
 * cancellation, and nothing says how many were paying a month ago. So the counts are kept with
 * each day's snapshot, and everything that needs "then" reads an older day.
 *
 * What cannot be known yet is null, never 0: "no one has cancelled" and "we cannot tell" must
 * not look the same.
 */
export interface MemberCounts {
  /** Shops with a contract that is not in arrears (some may still be before the first charge). */
  paying: number;
  /** Shops with a contract whose last payment failed. */
  pastDue: number;
  /** Inside the card-free trial. */
  trialing: number;
  /** The trial is over and they never made a contract. */
  trialEnded: number;
  canceled: number;
  signups30d: number;
  cancels30d: number;
  /** Everyone whose trial period is over, contract or not. */
  finishedTrials: number;
  /** Of those, how many ever made a contract. */
  converted: number;
  /** From Stripe; null when Stripe could not be read that day. */
  mrrJpy: number | null;
  /** The contracts mrrJpy adds up; null with it. */
  chargedContracts: number | null;
}

export interface BusinessNumbers extends MemberCounts {
  takenOn: string;
  arrJpy: number | null;
  arpuJpy: number | null;
  /** converted / finishedTrials. */
  conversionRate: number | null;
  /** Cancellations in 30 days / contracts 30 days earlier. */
  churnRate30d: number | null;
  /** Sales one contract brings until it ends, at today's average and churn. Not profit. */
  lifetimeSalesJpy: number | null;
  /** How many contracts there were 30 days earlier, and the day that was counted. */
  contracts30dAgo: { takenOn: string; count: number } | null;
}

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;
/** A missed day or two still gives a fair "30 days ago"; much older does not. */
const WINDOW_SLACK_DAYS = 3;

/** `count / of`, or null when there is nothing to divide by. */
const share = (count: number, of: number): number | null => (of > 0 ? count / of : null);

export function businessNumbers(history: ReadonlyArray<{ takenOn: string; decision: { members?: MemberCounts } }>): BusinessNumbers | null {
  const days = history
    .flatMap((h) => (h.decision?.members ? [{ takenOn: h.takenOn, at: Date.parse(h.takenOn), members: h.decision.members }] : []))
    .sort((a, b) => a.at - b.at);
  const latest = days.at(-1);
  if (!latest) return null;
  const m = latest.members;

  const before = days.filter((d) => {
    const ago = Math.round((latest.at - d.at) / DAY_MS);
    return ago >= WINDOW_DAYS && ago <= WINDOW_DAYS + WINDOW_SLACK_DAYS;
  }).at(-1);
  const contracts30dAgo = before ? { takenOn: before.takenOn, count: before.members.paying + before.members.pastDue } : null;

  const arpuJpy = m.mrrJpy === null || m.chargedContracts === null ? null : share(m.mrrJpy, m.chargedContracts);
  // A shop that joined and left inside the window is a cancellation but was not there before.
  const churn = contracts30dAgo ? share(m.cancels30d, contracts30dAgo.count) : null;
  const churnRate30d = churn === null ? null : Math.min(1, churn);
  return {
    ...m,
    takenOn: latest.takenOn,
    arrJpy: m.mrrJpy === null ? null : m.mrrJpy * 12,
    arpuJpy,
    conversionRate: share(m.converted, m.finishedTrials),
    churnRate30d,
    lifetimeSalesJpy: arpuJpy !== null && churnRate30d ? arpuJpy / churnRate30d : null,
    contracts30dAgo,
  };
}
