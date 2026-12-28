import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { question, wayBack } from "./use-unsaved-guard";

type Parts = { tab?: boolean; link?: { path: string; search?: string; origin?: string; target?: string } };
/** A click on something inside a tab that is not open, or inside a link. */
function click({ tab, link }: Parts, keys: Partial<MouseEvent> = {}): MouseEvent {
  const closest = (selector: string) => {
    if (selector.startsWith('[role="tab"]')) return tab ? {} : null;
    return link ? { target: link.target ?? "", origin: link.origin ?? "https://app.example", pathname: link.path, search: link.search ?? "" } : null;
  };
  return { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...keys, target: { closest } } as unknown as MouseEvent;
}

describe("leaving a form that is not saved", () => {
  beforeEach(() => vi.stubGlobal("location", { origin: "https://app.example", pathname: "/billing/", search: "?tab=pricing" }));
  afterEach(() => vi.unstubAllGlobals());

  it("asks before another tab or another page takes the form away", () => {
    expect(question(click({ tab: true }))).toContain("ほかのタブ");
    expect(question(click({ link: { path: "/orders/" } }))).toContain("このページを離れますか");
    expect(question(click({ link: { path: "/billing/", search: "?tab=plan" } }))).toContain("このページを離れますか");
  });

  it("does not ask when the form stays: the same page, a new browser tab, another site, a plain button", () => {
    expect(question(click({}))).toBeNull();
    expect(question(click({ link: { path: "/billing", search: "?tab=pricing" } }))).toBeNull();
    expect(question(click({ link: { path: "/orders/", target: "_blank" } }))).toBeNull();
    expect(question(click({ link: { path: "/orders/" } }, { ctrlKey: true }))).toBeNull();
    expect(question(click({ link: { path: "/orders/", origin: "https://www.ebay.com" } }))).toBeNull();
  });

  it("is on every settings form with fields to type in", () => {
    for (const name of ["ProfitPolicyCard", "PricingTab", "AutoPublishTab", "PlanTab"]) {
      const code = readFileSync(join(__dirname, "../components/settings", `${name}.tsx`), "utf8");
      expect(code, name).toMatch(/useUnsavedGuard\(unsaved\)/);
      expect(code, name).toContain("<UnsavedNote unsaved={unsaved} />");
    }
  });
});

describe("the back button on a form that is not saved", () => {
  const at = (path: string, id: string | null = null, n: number | null = null) => ({ path, id, n });

  it("goes back to the form, however far the step was and whichever way", () => {
    expect(wayBack(at("/products/detail", "p1", 5), at("/orders", null, 4))).toBe(1);
    expect(wayBack(at("/products/detail", "p1", 5), at("/", null, 2))).toBe(3);
    expect(wayBack(at("/products/detail", "p1", 5), at("/orders", null, 6))).toBe(-1);
    expect(wayBack(at("/products/detail", "p1", 5), at("/products/detail", "p2", 4))).toBe(1);
  });

  it("takes one step where the browser does not count", () => {
    expect(wayBack(at("/billing"), at("/orders"))).toBe(1);
    expect(wayBack(at("/billing", null, 3), at("/orders"))).toBe(1);
  });

  it("does not ask when the form stays: the list on a phone, another tab of the page", () => {
    expect(wayBack(at("/drafts", "p1", 5), at("/drafts", null, 4))).toBe(0);
    expect(wayBack(at("/drafts", null, 4), at("/drafts", "p1", 5))).toBe(0);
    expect(wayBack(at("/billing", null, 5), at("/billing", null, 4))).toBe(0);
  });

  it("is loaded on every page before the router starts to listen", () => {
    const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
    expect(read("app/layout.tsx")).toContain("<MobileNavProvider>");
    expect(read("components/MobileNav.tsx")).toContain('import "@/lib/use-unsaved-guard";');
    expect(read("lib/use-unsaved-guard.ts")).toMatch(/^if \(typeof window !== "undefined"\) window\.addEventListener\("popstate", onPop, true\);$/m);
  });
});
