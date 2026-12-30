import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contractLine, planChangeLines, type PlanChange } from "./plan-change";

const trial = { currentPeriodEnd: "2027-03-07T08:00:00Z", trialEnd: "2027-03-07T08:00:00Z", cancelAtPeriodEnd: false };
const paid = { ...trial, trialEnd: null };
const said = (change: Partial<PlanChange>) =>
  planChangeLines({ from: "standard", to: "pro", priceNow: 2980, subscription: trial, managedProducts: 3, ...change }).join("\n");

describe("what the seller reads before the plan changes", () => {
  it("says both prices, and that a free trial stays free", () => {
    expect(said({})).toContain("毎月2,980円 → 毎月7,980円(税込)");
    expect(said({})).toContain("2027/3/7までは0円のままです。その日から、毎月7,980円を自動で請求します。");
    expect(said({})).not.toContain("日割り");
  });
  it("says which way the difference goes once the shop pays", () => {
    expect(said({ subscription: paid })).toMatch(/次の請求\(2027\/3\/7\)に足します/);
    expect(said({ subscription: paid, from: "pro", to: "standard", priceNow: 7980 })).toMatch(/次の請求\(2027\/3\/7\)から引きます/);
  });
  it("does not promise a charge to a shop that is leaving", () => {
    for (const s of [trial, paid]) {
      const text = said({ subscription: { ...s, cancelAtPeriodEnd: true } });
      expect(text).toContain("解約の予約はそのままです。2027/3/7に契約が終わります。");
      expect(text).not.toMatch(/請求します|次の請求/);
    }
  });
  it("does not make up a date it could not read, nor take it for free", () => {
    expect(said({ subscription: null, priceNow: null })).toContain("請求の日は読み込めませんでした");
    expect(said({ subscription: null, priceNow: null })).not.toMatch(/0円のまま|Invalid|null/);
  });
  it("counts the day in Japan", () => {
    const late = "2027-03-06T20:00:00Z";
    expect(said({ subscription: { ...trial, currentPeriodEnd: late, trialEnd: late } })).toContain("2027/3/7まで");
  });
  it("shows what an older contract really costs", () => {
    expect(said({ priceNow: 7000 })).toContain("毎月7,000円 → 毎月7,980円");
  });
  it("says that the prices are before the discount, only when there is one", () => {
    expect(said({ subscription: { ...trial, discount: { priceAmount: 0, until: null } } })).toContain("割引の前の金額です");
    expect(said({ subscription: { ...trial, discount: null } })).not.toContain("割引");
  });
  it("warns when the smaller plan does not hold the shop's products", () => {
    const down = { from: "pro", to: "standard", priceNow: 7980 } as const;
    expect(said({ ...down, managedProducts: 1500 })).toContain("新しい商品は取り込まれなくなります");
    expect(said({ ...down, managedProducts: 1499 })).not.toContain("取り込まれなくなります");
    expect(said({ ...down, managedProducts: null })).not.toMatch(/取り込まれなくなります|null/);
  });
});

describe("what the button to Stripe signs the shop up for", () => {
  it("names the plan and the price, and is free only when it is", () => {
    expect(contractLine("standard", "trialing")).toMatch(/「スタンダードプラン」\(毎月2,980円・税込\).*無料期間が終わると/);
    expect(contractLine("pro", "pending_payment")).toMatch(/毎月7,980円.*30日間は無料/);
    for (const status of ["trial_expired", "canceled", "canceled_grace"]) {
      expect(contractLine("standard", status)).toMatch(/すぐに最初の料金がかかります/);
      expect(contractLine("standard", status)).not.toContain("無料");
    }
  });
});

it("changes the plan only from the confirmation", () => {
  const screen = readFileSync(new URL("../components/settings/PlanTab.tsx", import.meta.url), "utf8");
  expect([...screen.matchAll(/changePlan\((\w+)\)/g)].map((m) => m[1])).toEqual(["confirmingPlan"]);
});
