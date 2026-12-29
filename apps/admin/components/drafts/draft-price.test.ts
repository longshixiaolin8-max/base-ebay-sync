import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { draftPrice, draftPriceStop } from "./draft-price";
import type { ProfitPreviewData } from "./ProfitPreview";

const at = (priceUsdCents: number) => ({ priceUsdCents, netJpy: 0, profitJpy: 0 });
const settings: ProfitPreviewData = { ok: true, floorUsdCents: 9_000, targetUsdCents: 15_000, atFloor: at(9_000), atTarget: at(15_000), current: null, pausedReason: null, fxRateDate: null };

describe("the eBay price typed for a draft", () => {
  it("is read the way sellers type it", () => {
    for (const text of ["200", "２００", "$200", "200ドル", "２００ ドル", " 200.00 "]) expect(draftPrice(text, "150.00", settings), text).toEqual({ kind: "ok", usdCents: 20_000, plain: "200.00", caution: null });
    expect(draftPrice("1,200", "", null)).toMatchObject({ usdCents: 120_000 });
    expect(draftPrice("1000000", "", null)).toMatchObject({ usdCents: 100_000_000 });
    expect(draftPrice("19.99", "", null)).toMatchObject({ usdCents: 1_999 });
  });

  it("is refused, not guessed, when it is no clear dollar price", () => {
    for (const text of ["1,5", "abc", "-5", "0", "0.001", "15%", "１５％", "2万", "ドル", "200〜300", "1.2.3", "1000000.01", "30000000", "30,000円", "¥30000", "￥30000"]) {
      expect(draftPrice(text, "150.00", settings).kind, text).toBe("problem");
      expect(draftPriceStop(text, "150.00"), text).toBeTruthy();
      expect(draftPriceStop(text, ""), text).toBeTruthy();
    }
  });

  it("may be under the lowest profit, which is raised when sent", () => {
    expect(draftPrice("80", "150.00", settings)).toMatchObject({ kind: "ok", usdCents: 8_000, caution: null });
  });

  it("is asked about when far from the usual one, such as yen without a sign", () => {
    expect(draftPrice("20000", "150.00", settings)).toMatchObject({ kind: "ok", caution: expect.stringContaining("おすすめの価格") });
    expect(draftPrice("20000", "150.00", null)).toMatchObject({ kind: "ok", caution: expect.stringContaining("前の値段") });
    expect(draftPrice("20000", "", null)).toMatchObject({ kind: "ok", caution: null });
  });

  it("stops a save that would leave the old price without a word", () => {
    expect(draftPriceStop("", "150.00")).toContain("値段を入れてください");
    expect(draftPriceStop("  ", "150.00")).toContain("値段を入れてください");
    expect(draftPriceStop("", "")).toBeNull();
    expect(draftPriceStop("150.00", "150.00")).toBeNull();
  });
});

it("no number box changes its number while the page is scrolled", () => {
  const files = ["app", "components"].flatMap((dir) => {
    const root = join(__dirname, "../..", dir);
    return (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx")).map((f) => join(root, f));
  });
  expect(files.length).toBeGreaterThan(50);
  expect(files.filter((f) => readFileSync(f, "utf8").includes(`type="number"`))).toEqual([]);
});
