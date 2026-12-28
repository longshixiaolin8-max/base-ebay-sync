import { describe, expect, it } from "vitest";
import { OPTIONAL_SETUP_STEPS, setupSteps, todayTasks, type SetupState, type TodaySummary } from "./today-tasks";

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

  it("lists products that only wait for the approval, once eBay is connected", () => {
    const setup = { baseConnected: true, ebayConnected: true, ebayPoliciesConfigured: true, ebayLocationConfigured: true, profitPolicySet: true, productsImported: true, autoPublishEnabled: false };
    expect(todayTasks({ ...empty, reviewPending: 2, setup }).map((t) => [t.label, t.href, t.urgent])).toEqual([["承認を待っている商品 2件", "/drafts/", false]]);
    expect(todayTasks({ ...empty, reviewPending: 2, setup: { ...setup, ebayConnected: false } })).toEqual([]);
    expect(todayTasks({ ...empty, reviewPending: 0, setup })).toEqual([]);
  });

  it("puts a double sale first, as urgent, and does not count it again as an ordinary error", () => {
    const tasks = todayTasks({
      ...empty,
      unshipped: { ...empty.unshipped, count: 3, overdueCount: 1 },
      syncErrors: 3,
      doubleSales: 1,
    });
    expect(tasks.map((t) => [t.key, t.urgent])).toEqual([
      ["doubleSale", true],
      ["unshipped", true],
      ["errors", false],
    ]);
    expect(tasks[0]!.label).toBe("同じ商品が BASE と eBay の両方で売れました 1件");
    expect(tasks[0]!.hint).toContain("BASE の注文を取り消して");
    expect(tasks[2]!.label).toBe("同期エラー 2件");
  });

  it("shows an eBay cancellation request as urgent and a cancelled or returned order to restock, without counting the request as an error", () => {
    const tasks = todayTasks({ ...empty, syncErrors: 2, cancelRequests: 1, awaitingRestock: 2 });
    expect(tasks.map((t) => [t.key, t.urgent])).toEqual([
      ["cancelRequests", true],
      ["restock", false],
      ["errors", false],
    ]);
    expect(tasks[0]!.label).toBe("eBay でキャンセルの申し出 1件");
    expect(tasks[0]!.hint).toContain("セラーハブ");
    expect(tasks[1]).toMatchObject({ label: "キャンセル・返品された注文 2件", href: "/orders/?status=RESTOCK" });
    expect(tasks[1]!.hint).toContain("在庫に戻すか");
    expect(tasks[2]!.label).toBe("同期エラー 1件");
    expect(todayTasks({ ...empty, syncErrors: 1, cancelRequests: 1 }).map((t) => t.key)).toEqual(["cancelRequests"]);
  });

  it("shows no ordinary-error item when every unresolved error is a double sale", () => {
    expect(todayTasks({ ...empty, syncErrors: 2, doubleSales: 2 }).map((t) => t.key)).toEqual(["doubleSale"]);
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
      "templatesSaved",
      "autoPublishEnabled",
    ]);
    expect(steps.every((s) => !s.done)).toBe(true);
  });

  it("marks the template step done once the shop saved one (an older API leaves it open), and keeps it optional", () => {
    expect(setupSteps(none).find((s) => s.key === "templatesSaved")).toMatchObject({ done: false, href: "/templates/" });
    expect(setupSteps({ ...none, templatesSaved: true }).find((s) => s.key === "templatesSaved")?.done).toBe(true);
    expect(OPTIONAL_SETUP_STEPS.has("templatesSaved")).toBe(true);
    expect(OPTIONAL_SETUP_STEPS.has("baseConnected")).toBe(false);
  });

  it("the profit-policy task moves into the checklist when setup state is known", () => {
    const withSetup = todayTasks({ ...empty, profitPolicySet: false, setup: none });
    expect(withSetup.map((t) => t.key)).not.toContain("policy");
  });
});
