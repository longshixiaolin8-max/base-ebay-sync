import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NAV_DETAILS, NAV_MAIN, NAV_SETTINGS } from "./nav";

/** A seller can only follow a sentence that names a screen or a button if something on screen has that name. */
const ROOT = join(__dirname, "..", "..", "..");
const sources = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "dist" ? [] : sources(path);
    return /\.tsx?$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name) ? [path] : [];
  });
/** Without comments: they are not shown. The "/*" of accept="image/*" starts none. */
const withoutComments = (code: string) => code.replace(/(?<![\w*])\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const text = (f: string) => withoutComments(readFileSync(join(ROOT, f), "utf8"));

const SCREENS = ["apps/admin/app", "apps/admin/components", "apps/admin/lib"].flatMap(sources);
const SERVER = [
  ...sources("packages"),
  ...sources("services/lambdas"),
];

/** Quoted words that are not names on our screens: eBay's own words, and examples of the seller's text; 対応開始前 is BASE's. */
const NOT_OURS = new Set(["Below Standard", "Payments", "Unknown(不明)", "【商品の状態】…", "サイズ：", "留め具は問題なく閉まります", "取引の不備", "有料化済み", "対応開始前"]);

export const quotedButNowhere = (shown: string, texts: string[]) => {
  const outside = shown.replace(/「[^「」\n]*」/g, "");
  const quoted = texts.flatMap((t) => [...t.matchAll(/「([^「」\n${}]{2,30})」/g)].map((m) => m[1]!));
  return [...new Set(quoted)].filter((q) => !NOT_OURS.has(q) && !outside.includes(q)).sort();
};

describe("names in the guidance", () => {
  const all = SCREENS.map(text);

  it("are the names on the screens", () => {
    expect(quotedButNowhere(all.join("\n"), [...all, ...SERVER.map(text)])).toEqual([]);
  });

  it("notices a name that is only ever mentioned", () => {
    expect(quotedButNowhere("<h2>値段</h2>「古い名前」の「値段」", ["「古い名前」の「値段」で決めます"])).toEqual(["古い名前"]);
  });

  it("reads what follows a file field", () => {
    expect(withoutComments('<input accept="image/*" />整える{/* a note */}')).toBe('<input accept="image/*" />整える{}');
  });

  it("no longer use a screen's old name", () => {
    const old = /商品マスター|請求・設定|システム状態/;
    // The page behind 「プラン・各種設定」 still has its old heading; the terms describe the data, not a screen.
    const known = ["apps/admin/app/billing/page.tsx", "apps/admin/app/terms/page.tsx"];
    expect([...SCREENS, ...SERVER].filter((f) => !known.includes(f) && old.test(text(f)))).toEqual([]);
  });

  it("do without words only a developer knows", () => {
    const jargon = /SKU|紐付|手持在庫|引当|セーフティ在庫|同期ステータス|元チャネル|未生成|DLQ|不整合\(|TODO|未実装|失敗ジョブ|目標利益率|プラットフォーム既定値|チャネル|インサイト|ファネル|ウォーターフォール|ヒートマップ|成約率|同期成功率|同期信頼度|[日週月]次|原価|冪等|楽観ロック|OAuth|MFA/;
    // The operator's own screen, the two legal pages, and the plan's usage table (its rows are the plan's terms).
    const known = /app\/(ops|terms|privacy)\/|settings\/PlanTab\.tsx/;
    const shown = (f: string) => text(f).split("\n").filter((line) => /[ぁ-んァ-ヶ一-龠]|>\s*SKU/.test(line) && jargon.test(line));
    expect(SCREENS.filter((f) => !known.test(f)).flatMap((f) => shown(f).map((line) => `${f}: ${line.trim()}`))).toEqual([]);
  });

  it("never ask for a card: its number is typed on Stripe's own page", () => {
    const card = /cc-(number|csc|exp)|cardNumber|card_number|\bcvc\b/i;
    expect([...SCREENS, ...SERVER].filter((f) => card.test(text(f)))).toEqual([]);
  });

  it("call what the seller paid for a product by one name", () => {
    const other = /仕入(原価|価格|れ価格)/;
    expect([...SCREENS, ...SERVER].filter((f) => other.test(text(f)))).toEqual([]);
  });

  it("are the same in the menu and at the top of the page", () => {
    const wrong = [...NAV_MAIN, ...NAV_SETTINGS, ...NAV_DETAILS].filter(({ href, label }) => {
      const page = text(`apps/admin/app${href}/page.tsx`);
      const headings = [...page.matchAll(/<h1>([^<{]+)<\/h1>|<PageHeader\s+title="([^"]+)"/g)].map((m) => (m[1] ?? m[2])!);
      return headings.length > 0 && href !== "/billing" && !headings.some((h) => h.startsWith(label));
    });
    expect(wrong.map((l) => l.label)).toEqual([]);
  });
});
