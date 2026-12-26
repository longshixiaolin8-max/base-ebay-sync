import { describe, expect, it } from "vitest";
import { isKeywordLine, withoutKeywordLines, withoutKeywordLinesHtml } from "./keyword-lines.js";
import { analyzeProduct, buildDescriptionHtml, type RuleSourceProduct } from "./rule-listing.js";

const TAGS = "Mexico / Taxco / vintage / ITALY / イタリア / 925 / 950 / USA / 古着 / ホピ / ズニ / ナバホ / 天然石 / etc";

describe("search-word lines of a BASE description", () => {
  it("knows them from lines about the item", () => {
    for (const line of [TAGS, "#古着 #ヴィンテージ #指輪", "検索ワード：ナバホ、ホピ", "Keywords: navajo, hopi"]) expect(isKeywordLine(line), line).toBe(true);
    for (const line of [
      "サイズ : S / M / L / XL / XXL / 3L / 4L / 5L",
      "S / M / L / XL",
      "タグ : 付き",
      "刻印 925 / Mexico",
      "https://example.com/a/b/c/d/e/f/g/h/i",
      "#1 の人気商品です",
      "シルバービーズにブラックのアクセントが映える、落ち着いた表情のヴィンテージブレスレット。",
      "",
    ]) expect(isKeywordLine(line), line).toBe(false);
  });

  it("leaves the rest of the text as written", () => {
    expect(withoutKeywordLines(`素材 : 銀\n\n${TAGS}`)).toBe("素材 : 銀");
    expect(withoutKeywordLines("素材 : 銀\n\n")).toBe("素材 : 銀\n\n");
  });

  it("takes them out of a draft made earlier, and only from the shop's Japanese text", () => {
    const head = "<h2>Bracelet</h2><p>Please check all photos for details.</p>";
    const jp = (t: string) => `${head}<h3>Original description (Japanese)</h3><p>${t}</p>`;
    expect(withoutKeywordLinesHtml(jp(`純銀です。<br><br>${TAGS}`))).toBe(jp("純銀です。"));
    expect(withoutKeywordLinesHtml(jp(TAGS))).toBe(head);
    expect(withoutKeywordLinesHtml(jp("純銀です。"))).toBe(jp("純銀です。"));
    expect(withoutKeywordLinesHtml(`<p>${TAGS}</p>`)).toBe(`<p>${TAGS}</p>`);
  });

  it("reads neither the item's condition nor its metal from them", () => {
    const product: RuleSourceProduct = { titleJa: "ブレスレット", descriptionJa: `クロスチャームが付いています。\nシルバー925 / ${TAGS}`, brand: null, material: null, sizeLabel: null, priceJpy: 1000, imageCount: 1 };
    const a = analyzeProduct(product);
    expect(a.gaps).toContain("condition_not_stated");
    expect(a.itemSpecifics.Metal).toBeUndefined();
    expect(buildDescriptionHtml("Bracelet", "USED_GOOD", a, product.descriptionJa)).not.toContain("ナバホ");
  });
});
