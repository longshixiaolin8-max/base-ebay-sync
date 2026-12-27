import { describe, expect, it } from "vitest";
import { confirmWithoutCostNote, costMissingNote } from "./cost-missing";

const order = (costMissing: boolean, finalized = false) => ({ profit: { costMissing, finalized } });

describe("orders without a purchase cost", () => {
  it("says how many there are next to a total, and nothing when there is none", () => {
    expect(costMissingNote(1200)).toBe("仕入れ値が未入力の注文が1,200件あり、その分は仕入れを引いていません。");
    expect(costMissingNote(0)).toBeNull();
    // An answer from before this was added.
    expect(costMissingNote(undefined)).toBeNull();
  });

  it("warns before a profit is confirmed without the cost, for those not confirmed yet", () => {
    expect(confirmWithoutCostNote([order(false), order(false, true)])).toBeNull();
    expect(confirmWithoutCostNote([order(true, true)])).toBeNull();
    expect(confirmWithoutCostNote([order(true)])).toMatch(/^この注文は仕入れ値が未入力です。/);
    expect(confirmWithoutCostNote([order(true), order(false), order(true)])).toMatch(/^うち2件は仕入れ値が未入力です。/);
  });
});
