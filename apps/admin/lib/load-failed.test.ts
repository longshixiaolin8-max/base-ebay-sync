import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** 「注文は0件です」 while the server is down makes a seller miss an order: a screen that can say
 *  "there is nothing" must also have something else to say when it could not read. */
const ADMIN = join(__dirname, "..");
const screens = (dir: string): string[] =>
  readdirSync(join(ADMIN, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? screens(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : []));

/** Say it in their own words, with their own way to read again. */
const OWN_WORDS: Record<string, string> = {
  "app/products/detail/page.tsx": "読み込みに失敗しました: ",
  "app/system-health/page.tsx": "読み込めませんでした。「更新」",
};

export const silentOnFailure = (path: string, code: string) =>
  code.includes("<EmptyState>") && code.includes("apiGet") && !code.includes("<LoadFailed") && !(OWN_WORDS[path] && code.includes(OWN_WORDS[path]));

describe("a screen that could not read says so", () => {
  it("never leaves only 「ありません」 to show", () => {
    const all = ["app", "components"].flatMap(screens);
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter((f) => silentOnFailure(f, readFileSync(join(ADMIN, f), "utf8")))).toEqual([]);
  });

  it("finds a screen that forgot", () => {
    const list = 'apiGet("/admin/orders"); return <EmptyState>注文はありません。</EmptyState>';
    expect(silentOnFailure("app/x/page.tsx", list)).toBe(true);
    expect(silentOnFailure("app/x/page.tsx", `${list}<LoadFailed onRetry={load} />`)).toBe(false);
    expect(silentOnFailure("app/products/detail/page.tsx", list)).toBe(true);
  });
});
