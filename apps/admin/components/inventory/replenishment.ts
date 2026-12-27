/** Read-only replenishment estimate. No external API, DB writes or AI.
 * Uses recorded sales units (not revenue), net available inventory, and the
 * merchant's own lead time. Lost sales before delivery cannot be recovered
 * automatically and are shown separately from the suggested purchase quantity.
 */
export interface ReplenishmentInput {
  available: number;
  salesPerDay: number;
  windowDays: number;
  leadDays: number;
  coverageDays: number;
  extraBuffer: number;
}
export type ReplenishmentResult =
  | { state: "insufficient_history" }
  | { state: "estimate"; observedUnits: number; daysUntilStockout: number; leadDemand: number;
      shortageBeforeArrival: number; expectedRemainingAtArrival: number;
      targetAtArrival: number; suggestedUnits: number };

function whole(n: number, min: number, max: number): boolean {
  return Number.isSafeInteger(n) && n >= min && n <= max;
}

export function estimateReplenishment(input: ReplenishmentInput): ReplenishmentResult {
  const { available, salesPerDay, windowDays, leadDays, coverageDays, extraBuffer } = input;
  if (!whole(available, 0, 1_000_000_000) || !whole(extraBuffer, 0, 1_000_000_000) ||
      !whole(windowDays, 1, 90) || !whole(leadDays, 0, 365) || !whole(coverageDays, 1, 365) ||
      !Number.isFinite(salesPerDay) || salesPerDay < 0) {
    throw new RangeError("日数と数を確かめてください（日数は365日まで、「何日ぶんほしいか」は1日から）。");
  }
  // The existing API divides integer sold units by windowDays. Recover the
  // integer numerator and reject inconsistent inputs rather than over-round.
  const raw = salesPerDay * windowDays;
  const observedUnits = Math.round(raw);
  if (!whole(observedUnits, 0, 1_000_000_000) || Math.abs(raw - observedUnits) > 0.000001) {
    throw new RangeError("売れた数の記録が合わないため、計算できません。");
  }
  if (windowDays < 7 || observedUnits < 3) return { state: "insufficient_history" };
  const leadDemand = Math.ceil(observedUnits * leadDays / windowDays);
  const expectedRemainingAtArrival = Math.max(0, available - leadDemand);
  const shortageBeforeArrival = Math.max(0, leadDemand - available);
  const targetAtArrival = Math.ceil(observedUnits * coverageDays / windowDays) + extraBuffer;
  return {
    state: "estimate",
    observedUnits,
    daysUntilStockout: available * windowDays / observedUnits,
    leadDemand,
    shortageBeforeArrival,
    expectedRemainingAtArrival,
    targetAtArrival,
    suggestedUnits: Math.max(0, targetAtArrival - expectedRemainingAtArrival),
  };
}
