import { describe, expect, it } from "vitest";
import type { Readiness } from "@ai-ec/core";
import type { TodaySummary } from "../components/dashboard/today-tasks";
import { homeStatus, homeTodo, ordersByShopText, yenFromUsdCents } from "./home";

const step = (key: string, ok: boolean, href: string | null = "/auto-publish-setup/") =>
  ({ key, ok, label: key, hint: `${key}のヒント`, href }) as Readiness["steps"][number];

const today: TodaySummary = {
  unshipped: { count: 0, oldestPlacedAt: null, overdueCount: 0, oldest: [] },
  trackingNotSynced: 0,
  listingHolds: 2,
  priceHolds: 0,
  pausedForLoss: 0,
  syncErrors: 2,
  profitPolicySet: true,
};
const healthy = { base: "HEALTHY", ebay: "HEALTHY", baseReasons: [], ebayReasons: [] };

describe("homeStatus", () => {
  it("says auto-publish runs, with today's count", () => {
    const s = homeStatus({ ready: true, steps: [step("a", true)], next: null, autoPublish: { maxPerDay: 1500, publishedToday: 1 } } as never);
    expect(s.tone).toBe("ok");
    expect(s.title).toBe("自動出品は動いています");
    expect(s.sub).toContain("今日は 1 件を自動で出品しました(プランの上限 1,500 件まで)");
  });

  it("counts the steps left and points at the next one", () => {
    const steps = [step("a", true), step("b", false, "/onboarding/"), step("c", false)];
    const s = homeStatus({ ready: false, steps, next: steps[1], autoPublish: { maxPerDay: 2, publishedToday: 0 } } as never);
    expect(s).toMatchObject({ tone: "todo", remaining: 2, title: "あと2つで自動出品が始まります", action: { href: "/onboarding/" } });
    expect(s.sub).toBe("次: b。bのヒント");
  });

  it("does not say that it runs while a site refuses the login", () => {
    const ready = { ready: true, steps: [step("a", true)], next: null, autoPublish: { maxPerDay: 1500, publishedToday: 1 } } as never;
    const reasons = ["an authentication failure was recorded for base"];
    const s = homeStatus(ready, { ...healthy, base: "ISOLATED", baseReasons: reasons });
    expect(s).toMatchObject({ tone: "todo", remaining: 1, title: "自動出品は止まっています", action: null });
    expect(s.sub).toMatch(/^BASEとの接続/);
    expect(homeStatus(ready, { base: "ISOLATED", ebay: "ISOLATED", baseReasons: reasons, ebayReasons: reasons }).sub).toMatch(/^BASEとeBayとの接続/);
    // A site that is only busy comes back by itself.
    expect(homeStatus(ready, { ...healthy, ebay: "ISOLATED", ebayReasons: ["a 429 (rate limited)"] }).tone).toBe("ok");
    expect(homeStatus(ready, healthy).tone).toBe("ok");
  });

  it("shows no button for a step the app does itself (the exchange rate)", () => {
    const steps = [step("fx_rate", false, null)];
    const s = homeStatus({ ready: false, steps, next: steps[0], autoPublish: { maxPerDay: 2, publishedToday: 0 } } as never);
    expect(s.action).toBeNull();
  });
});

describe("homeTodo", () => {
  it("gives each task a button label", () => {
    const t = homeTodo(today, healthy);
    expect(t.map((x) => [x.key, x.action])).toEqual([
      ["holds", "確認する"],
      ["errors", "内容を見る"],
    ]);
  });

  it("puts a broken connection first, as a reconnect button", () => {
    const t = homeTodo(today, { ...healthy, ebay: "ISOLATED", ebayReasons: ["an authentication failure was recorded at ..."] });
    expect(t[0]).toMatchObject({ key: "reconnect-ebay", urgent: true, reconnect: "ebay", action: "再接続する" });
    // Left alone because the site is busy: connecting again would not help.
    expect(homeTodo(null, { ...healthy, ebay: "ISOLATED", ebayReasons: ["a 429 (rate limited) response was recorded for ebay's own API"] })).toEqual([]);
  });

  it("lists nothing while today's summary is loading, unless a connection is broken", () => {
    expect(homeTodo(null, healthy)).toEqual([]);
  });
});

describe("yenFromUsdCents", () => {
  it("converts with the day's rate and keeps dollars when there is none", () => {
    expect(yenFromUsdCents(10_000, 0.0062)).toEqual({ usd: 100, yen: 100 / 0.0062 });
    expect(yenFromUsdCents(10_000, null)).toEqual({ usd: 100, yen: null });
  });
});

describe("orders by shop", () => {
  it("always names both shops", () => {
    expect(ordersByShopText({ base: 2 }, 1200)).toBe("BASE 2・eBay 0（先月 1,200件）");
  });
});
