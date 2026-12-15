import { describe, expect, it } from "vitest";
import { estimateReplenishment } from "./replenishment";

const input = { available: 10, salesPerDay: 2, windowDays: 7, leadDays: 3, coverageDays: 7, extraBuffer: 1 };

describe("estimateReplenishment", () => {
  it("uses expected inventory at arrival, not the current stock alone", () => {
    expect(estimateReplenishment(input)).toEqual({
      state: "estimate", observedUnits: 14, daysUntilStockout: 5, leadDemand: 6,
      shortageBeforeArrival: 0, expectedRemainingAtArrival: 4, targetAtArrival: 15, suggestedUnits: 11,
    });
  });
  it("reports shortage before arrival separately from the order quantity", () => {
    const result = estimateReplenishment({ ...input, available: 2 });
    expect(result).toMatchObject({ state: "estimate", shortageBeforeArrival: 4, expectedRemainingAtArrival: 0, suggestedUnits: 15 });
  });
  it("does not suggest purchases when stock is already sufficient", () => {
    expect(estimateReplenishment({ ...input, available: 100 })).toMatchObject({ suggestedUnits: 0 });
  });
  it("handles sold out inventory and zero lead time", () => {
    expect(estimateReplenishment({ ...input, available: 0, leadDays: 0 })).toMatchObject({ daysUntilStockout: 0, suggestedUnits: 15 });
  });
  it("refuses sparse or short history", () => {
    for (const patch of [{ salesPerDay: 0 }, { salesPerDay: 2 / 7 }, { windowDays: 3 }]) {
      expect(estimateReplenishment({ ...input, ...patch })).toEqual({ state: "insufficient_history" });
    }
  });
  it("rounds fractional demand up and reconstructs integer observed units", () => {
    expect(estimateReplenishment({ ...input, available: 0, salesPerDay: 3 / 7, leadDays: 2, coverageDays: 8, extraBuffer: 0 }))
      .toMatchObject({ observedUnits: 3, leadDemand: 1, targetAtArrival: 4, suggestedUnits: 4 });
  });
  it("rejects invalid inputs", () => {
    for (const patch of [{ available: -1 }, { leadDays: 366 }, { coverageDays: 0 }, { extraBuffer: 1.5 },
      { salesPerDay: Infinity }, { salesPerDay: -1 }, { salesPerDay: 0.123 }, { windowDays: 0 }]) {
      expect(() => estimateReplenishment({ ...input, ...patch })).toThrow();
    }
  });
});
