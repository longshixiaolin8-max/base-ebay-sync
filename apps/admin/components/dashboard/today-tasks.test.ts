import { describe, expect, it } from "vitest";
import { setupSteps, todayTasks, type SetupState, type TodaySummary } from "./today-tasks";

const empty: TodaySummary = {
  unshipped: { count: 0, oldestPlacedAt: null, overdueCount: 0, oldest: [] },
  trackingNotSynced: 0,
  listingHolds: 0,
  priceHolds: 0,
  pausedForLoss: 0,
  syncErrors: 0,
  profitPolicySet: true,
};

describe("todayTasks", () => {
  it("is empty when nothing waits on the merchant", () => {
    expect(todayTasks(empty)).toEqual([]);
  });

  it("puts urgent work (late shipments, tracking, loss pauses) before the rest", () => {
    const tasks = todayTasks({
      ...empty,
      unshipped: { ...empty.unshipped, count: 3, overdueCount: 1 },
      trackingNotSynced: 1,
      listingHolds: 2,
      syncErrors: 4,
      profitPolicySet: false,
    });
    expect(tasks.map((t) => [t.key, t.urgent])).toEqual([
      ["unshipped", true],
      ["tracking", true],
      ["policy", false],
      ["holds", false],
      ["errors", false],
    ]);
    expect(tasks[0]!.label).toBe("未発送の注文 3件");
  });

  it("does not flag shipments as urgent before they are late", () => {
    const [t] = todayTasks({ ...empty, unshipped: { ...empty.unshipped, count: 2, overdueCount: 0 } });
    expect(t).toMatchObject({ key: "unshipped", urgent: false });
  });
});

describe("setupSteps", () => {
  const none: SetupState = {
    baseConnected: false,
    ebayConnected: false,
    ebayPoliciesConfigured: false,
    ebayLocationConfigured: false,
    profitPolicySet: false,
    productsImported: false,
    autoPublishEnabled: false,
  };

  it("lists every step in order, connections first and auto-publish last", () => {
    const steps = setupSteps(none);
    expect(steps.map((s) => s.key)).toEqual([
      "baseConnected",
      "ebayConnected",
      "ebayPoliciesConfigured",
      "ebayLocationConfigured",
      "productsImported",
      "profitPolicySet",
      "autoPublishEnabled",
    ]);
    expect(steps.every((s) => !s.done)).toBe(true);
  });

  it("the profit-policy task moves into the checklist when setup state is known", () => {
    const withSetup = todayTasks({ ...empty, profitPolicySet: false, setup: none });
    expect(withSetup.map((t) => t.key)).not.toContain("policy");
  });
});
