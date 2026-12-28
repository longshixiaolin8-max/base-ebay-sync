import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { question } from "./use-unsaved-guard";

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
