import { describe, expect, it } from "vitest";
import { hallmarkEn, metalFromHallmark, statedHallmark, withStatedHallmarkEn, withStatedHallmarkJa } from "./hallmark.js";
import { analyzeProduct, buildDescriptionHtml } from "./rule-listing.js";

const en = (description: string) => {
  const h = statedHallmark("リング", description);
  return h && hallmarkEn(h, true);
};

describe("hallmarks as the seller stated them", () => {
  it.each([
    ["刻印 : 925", "925"],
    ["・刻印：925 / STERLING", "925, STERLING"],
    ["刻印: TIFFANY&Co. 925", "TIFFANY&Co. 925"],
    ["刻印：シルバー925", "Silver 925"],
    ["内側に「925」の刻印があります。", "925"],
    ["「925」「MEXICO」の刻印あり", "925, MEXICO"],
    ["内径17mm K18刻印あり", "K18"],
    ["刻印はSV925です", "SV925"],
    ["刻印 : 925（十字架の裏）", "925 (on the back of the cross)"],
    ["刻印: SV925(リング内側にあります)", "SV925 (on the inside of the ring)"],
    ["刻印：925、MEXICO（留め具）", "925, MEXICO (on the clasp)"],
    ["「925」（内側）の刻印があります", "925 (on the inside)"],
    ["刻印: 925（職人の銘も）", "925 (see the Japanese text below)"],
    ["刻印: K18(750)", "K18 750"],
    ["刻印あり", "Yes (see the Japanese text below)"],
    ["刻印: 職人の銘", "Yes (see the Japanese text below)"],
    ["刻印なし", "None"],
    ["刻印: なし", "None"],
    ["刻印はありません。", "None"],
    ["刻印は薄くて判読できません", "Not confirmed"],
    ["刻印: 未確認", "Not confirmed"],
  ])("%s", (ja, expected) => expect(en(ja)).toBe(expected));

  it("says nothing when the seller did not", () => {
    expect(statedHallmark("シルバー925 リング", "サイズ : 12号")).toBeNull();
  });

  it("reaches the English description and the metal, though no silver word is written", () => {
    const p = { titleJa: "ヴィンテージ リング", descriptionJa: "中古品です。\n刻印 : 925", brand: null, material: null, sizeLabel: null, priceJpy: 5000, imageCount: 1 };
    const a = analyzeProduct(p);
    expect(a.itemSpecifics).toMatchObject({ Metal: "Sterling Silver", "Metal Purity": "925" });
    expect(buildDescriptionHtml("Vintage Ring", "USED_GOOD", a, p.descriptionJa)).toContain("<li>Hallmark: 925</li>");
  });
});

describe("the metal a hallmark means", () => {
  const metal = (d: string) => metalFromHallmark(statedHallmark("", d), d);
  it("follows the definition, and stays silent when it cannot", () => {
    expect(metal("刻印: K18")).toEqual({ purity: "18k" });
    expect(metal("刻印: 750")).toEqual({ purity: "18k" });
    expect(metal("刻印: Pt900")).toEqual({ metal: "Platinum", purity: "900" });
    expect(metal("刻印: STERLING / 925")).toEqual({ metal: "Sterling Silver", purity: "925" });
    expect(metal("刻印: 925\n金メッキ仕上げ")).toEqual({ purity: "925" });
    expect(metal("刻印: K18GP")).toEqual({});
    expect(metal("刻印: 925 / K18")).toEqual({});
    expect(metal("刻印: なし")).toEqual({});
  });
});

describe("an AI that did not find the mark", () => {
  const h = statedHallmark("", "刻印: 925");
  it("is corrected to what the seller stated", () => {
    expect(withStatedHallmarkEn("A silver ring. No hallmark is visible in the photos. Nice shine.", h, "plain")).toBe("A silver ring. Nice shine.\nHallmark: 925");
    expect(withStatedHallmarkEn("<ul><li>Color: Silver</li></ul><p>The stamp could not be confirmed.</p>", h, "html")).toBe("<ul><li>Color: Silver</li><li>Hallmark: 925</li></ul>");
    expect(withStatedHallmarkJa("銀色の指輪です。刻印は見当たりません。", h)).toBe("銀色の指輪です。\n・刻印: 925");
  });
  it("is left alone when it agrees, or when the seller stated nothing", () => {
    const text = "Sterling silver ring, stamped 925. No scratches.";
    expect(withStatedHallmarkEn(text, h, "plain")).toBe(text);
    expect(withStatedHallmarkEn("No hallmark visible.", null, "plain")).toBe("No hallmark visible.");
  });
});
