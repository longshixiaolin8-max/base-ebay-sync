import { describe, expect, it } from "vitest";
import { type MemberCounts, businessNumbers } from "./member-numbers.js";

const counts = (over: Partial<MemberCounts> = {}): MemberCounts => ({
  paying: 0, pastDue: 0, trialing: 0, trialEnded: 0, canceled: 0, signups30d: 0, cancels30d: 0, finishedTrials: 0, converted: 0, mrrJpy: 0, chargedContracts: 0,
  ...over,
});
const day = (takenOn: string, over?: Partial<MemberCounts>) => ({ takenOn, decision: { members: counts(over) } });

describe("businessNumbers", () => {
  it("is null until a day with counts exists (days from before this record do not count)", () => {
    expect(businessNumbers([])).toBeNull();
    expect(businessNumbers([{ takenOn: "2027-01-01", decision: {} }])).toBeNull();
  });

  it("works out sales a year, the average, conversion, churn and lifetime sales", () => {
    const n = businessNumbers([
      day("2027-01-01", { paying: 18, pastDue: 2 }),
      day("2027-01-31", { paying: 25, cancels30d: 1, finishedTrials: 40, converted: 10, mrrJpy: 99_500, chargedContracts: 25 }),
    ])!;
    expect(n).toMatchObject({ takenOn: "2027-01-31", arrJpy: 1_194_000, arpuJpy: 3_980, conversionRate: 0.25, churnRate30d: 0.05 });
    expect(n.lifetimeSalesJpy).toBeCloseTo(79_600);
    expect(n.contracts30dAgo).toEqual({ takenOn: "2027-01-01", count: 20 });
  });

  it("says it cannot tell instead of 0% when there is no record from 30 days ago", () => {
    const n = businessNumbers([day("2027-01-10", { paying: 5 }), day("2027-01-31", { paying: 5 })])!;
    expect(n.churnRate30d).toBeNull();
    expect(n.contracts30dAgo).toBeNull();
    // Too old is not "30 days ago" either.
    expect(businessNumbers([day("2026-12-01", { paying: 5 }), day("2027-01-31")])!.churnRate30d).toBeNull();
  });

  it("uses the closest day when the 30th day back was missed, over a month end and out of order", () => {
    const n = businessNumbers([day("2027-03-02", { cancels30d: 1 }), day("2027-01-30", { paying: 4 }), day("2027-01-29", { paying: 100 })])!;
    expect(n.takenOn).toBe("2027-03-02");
    expect(n.contracts30dAgo).toEqual({ takenOn: "2027-01-30", count: 4 });
  });

  it("does not turn an unread Stripe, no contracts or no churn into a number", () => {
    const unread = businessNumbers([day("2027-01-01", { paying: 3, mrrJpy: null, chargedContracts: null })])!;
    expect([unread.mrrJpy, unread.arrJpy, unread.arpuJpy]).toEqual([null, null, null]);
    const empty = businessNumbers([day("2027-01-01"), day("2027-01-31")])!;
    expect([empty.arrJpy, empty.arpuJpy, empty.conversionRate, empty.churnRate30d, empty.lifetimeSalesJpy]).toEqual([0, null, null, null, null]);
    const loyal = businessNumbers([day("2027-01-01", { paying: 5 }), day("2027-01-31", { paying: 5, mrrJpy: 14_900, chargedContracts: 5 })])!;
    expect(loyal.churnRate30d).toBe(0);
    expect(loyal.lifetimeSalesJpy).toBeNull();
  });

  it("never shows more than 100% churn when shops joined and left inside the 30 days", () => {
    expect(businessNumbers([day("2027-01-01", { paying: 1 }), day("2027-01-31", { cancels30d: 3 })])!.churnRate30d).toBe(1);
  });
});
