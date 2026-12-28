import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORT_FAQ } from "./support-faq";

const APP = join(__dirname, "..", "app");
const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");

describe("support page", () => {
  it("answers each question once, and every link opens a screen that exists", () => {
    expect(new Set(SUPPORT_FAQ.map((f) => f.question)).size).toBe(SUPPORT_FAQ.length);
    for (const { question, answer, link } of SUPPORT_FAQ) {
      expect(answer.length, question).toBeGreaterThan(0);
      if (link) expect(existsSync(join(APP, link.href.split("?")[0]!, "page.tsx")), link.href).toBe(true);
    }
  });

  it("links straight to a tab that the settings page has", () => {
    const tabs = SUPPORT_FAQ.flatMap((f) => f.link?.href.match(/^\/billing\?tab=(.+)$/)?.[1] ?? []);
    expect(tabs).toEqual(["pricing"]);
    for (const tab of tabs) expect(read("app/billing/page.tsx")).toContain(`id: "${tab}"`);
  });

  it("can be reached wherever a seller is told to contact support", () => {
    for (const screen of ["components/Sidebar.tsx", "components/settings/SecurityTab.tsx", "app/login/page.tsx", "app/sync-errors/detail/page.tsx", "app/page.tsx"]) {
      expect(read(screen), screen).toContain('href="/support"');
    }
  });
});
