import { describe, expect, it } from "vitest";
import { detailsOpenFor, isNavActive, NAV_DETAILS, NAV_MAIN, NAV_MOBILE, NAV_SETTINGS, navLabelFor } from "./nav";

describe("nav", () => {
  it("keeps the daily menu short and every page reachable", () => {
    expect(NAV_MAIN.map((l) => l.label)).toEqual(["ホーム", "出品する", "確認待ち", "商品", "注文", "売上・分析"]);
    const hrefs = [...NAV_MAIN, ...NAV_SETTINGS, ...NAV_DETAILS].map((l) => l.href);
    for (const page of ["/dashboard", "/products/new", "/drafts", "/products", "/orders", "/analytics", "/auto-publish-setup", "/onboarding", "/billing", "/sync-errors", "/channel-sync", "/inventory", "/commerce", "/system-health", "/audit-log"]) {
      expect(hrefs).toContain(page);
    }
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(NAV_MOBILE).toHaveLength(4);
  });

  it("matches a page, its trailing slash and the pages under it, not lookalikes", () => {
    expect(isNavActive("/products/", "/products")).toBe(true);
    expect(isNavActive("/products/detail/", "/products")).toBe(true);
    expect(isNavActive("/products-old/", "/products")).toBe(false);
    expect(isNavActive(null, "/products")).toBe(false);
    // The more specific link has its page.
    expect(isNavActive("/products/new/", "/products/new")).toBe(true);
    expect(isNavActive("/products/new/", "/products")).toBe(false);
    expect(navLabelFor("/products/new/")).toBe("出品する");
  });

  it("names the page for the top bar and opens the folded group on its pages", () => {
    expect(navLabelFor("/auto-publish-setup/")).toBe("自動出品の設定");
    expect(navLabelFor("/terms/")).toBeNull();
    expect(detailsOpenFor("/sync-errors/")).toBe(true);
    expect(detailsOpenFor("/products/")).toBe(false);
  });
});
