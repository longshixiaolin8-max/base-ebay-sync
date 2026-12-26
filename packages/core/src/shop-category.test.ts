import { describe, expect, it } from "vitest";
import { analyzeProduct, matchCategory, type RuleSourceProduct } from "./rule-listing.js";
import { categoryFromShop } from "./shop-category.js";

const product = (titleJa: string, own?: string[], above: string[] = []): RuleSourceProduct => ({
  titleJa,
  descriptionJa: "【商品の状態】目立った傷や汚れなし",
  brand: null,
  material: null,
  sizeLabel: null,
  priceJpy: 5000,
  imageCount: 1,
  shopCategories: own ? { own, above } : null,
});

/** The kind of item read for a product whose name does not say it. */
const kind = (own: string[], above: string[] = [], titleEn = "Cross Silver 925") => {
  const m = matchCategory(titleEn);
  if (m.ok) throw new Error("the title already says it");
  return categoryFromShop(titleEn, m, { own, above })?.match.rule.id ?? null;
};

describe("the item type from the shop's category on BASE", () => {
  it("settles a product whose name does not say what it is, and says so in the title", () => {
    expect(analyzeProduct(product("十字架 シルバー925")).gaps).toEqual(["no_category_rule"]);
    const a = analyzeProduct(product("十字架 シルバー925", ["リング"], ["アクセサリー"]));
    expect(a.gaps).toEqual([]);
    expect(a.categoryFromShop).toBe(true);
    expect(a.titleEn).toMatch(/ Ring$/);
    expect(a.category).toMatchObject({ ok: true, query: "sterling silver ring" });
    expect(a.notes).toContain("Item type from the shop's BASE category: リング.");
    // The drafted title says it from now on, so what the shop publishes is remembered for it.
    expect(matchCategory(a.titleEn!)).toMatchObject({ ok: true, rule: { id: "ring" } });
  });

  it("never replaces what the product's name says", () => {
    const a = analyzeProduct(product("シルバー ブレスレット", ["リング"]));
    expect(a.category).toMatchObject({ ok: true, rule: { id: "bracelet" } });
    expect(a.categoryFromShop).toBe(false);
  });

  it("tells which of two kinds in the name it is, only when it is one of them", () => {
    const m = matchCategory("Ring Necklace");
    if (m.ok) throw new Error();
    expect(categoryFromShop("Ring Necklace", m, { own: ["ネックレス"], above: [] })).toMatchObject({ titleEn: "Ring Necklace", match: { rule: { id: "necklace" } } });
    expect(categoryFromShop("Ring Necklace", m, { own: ["ブレスレット"], above: [] })).toBeNull();
  });

  it("adds men's or women's to clothing from the categories above it", () => {
    const a = analyzeProduct(product("コットン Tシャツ", ["Tシャツ"], ["メンズ", "トップス"]));
    expect(a.titleEn).toMatch(/^Men's .*T-Shirt$/);
    expect(a.category).toMatchObject({ ok: true, department: "Men" });
    expect(analyzeProduct(product("コットン Tシャツ", ["新作"], ["レディース"])).category).toMatchObject({ ok: true, department: "Women" });
    for (const own of [["メンズ", "レディース"], ["メンズライク"], ["レディース以外"], ["スカート", "レディース"]]) {
      expect(analyzeProduct(product("コットン Tシャツ", own)).gaps, own.join()).toContain("no_category_rule");
    }
  });

  it("never reads ウィメンズ as men's", () => {
    for (const word of ["ウィメンズ", "ウイメンズ", "レディーズ"]) {
      expect(analyzeProduct(product("コットン Tシャツ", ["Tシャツ"], [word])).category, word).toMatchObject({ ok: true, department: "Women" });
      expect(analyzeProduct(product(`${word} コットン Tシャツ`)).category, word).toMatchObject({ ok: true, department: "Women" });
    }
  });

  it.each([
    [["ピアス/イヤリング"], "earrings"],
    [["ネックレス・ペンダント"], "necklace"],
    [["PIERCE"], "earrings"],
    [["Rings"], "ring"],
    [["RING & NEW ITEMS"], "ring"],
    [["天然石ブレスレット"], "bracelet"],
    [["シルバーリング", "新作", "SALE", "一点物"], "ring"],
    [["その他", "指輪"], "ring"],
    [["Watches"], "wristwatch"],
  ])("%s is %s", (own, expected) => expect(kind(own)).toBe(expected));

  it.each([
    [["バッグチャーム"]],
    [["リングケース"]],
    [["指輪以外"]],
    [["腕時計バンド"]],
    [["時計ベルト"]],
    [["ネックレスチェーン"]],
    [["リングピアス"]],
    [["ピアス・リング"]],
    [["バッグ", "財布"]],
    [["財布/カードケース"]],
    [["着物", "浴衣"]],
    [["バッグ", "バッグチャーム"]],
    [["RING CASE"]],
    [["PS4"]],
    [["アクセサリー"]],
    [["新作"]],
    [["Spring"]],
    [["リングではありません"]],
    [[]],
  ])("%s does not settle it", (own) => expect(kind(own)).toBeNull());

  it("writes the word that covers both when a jewelry category names two", () => {
    const m = matchCategory("Cross Silver 925");
    if (m.ok) throw new Error();
    expect(categoryFromShop("Cross Silver 925", m, { own: ["ペンダント・ネックレス"], above: [] })?.titleEn).toBe("Cross Silver 925 Necklace");
    expect(categoryFromShop("Cross Silver 925", m, { own: ["ペンダント"], above: [] })?.titleEn).toBe("Cross Silver 925 Pendant");
  });

  it("does not read the kind of item from a category above: バッグ > チャーム is no bag", () => {
    expect(kind(["チャーム"], ["バッグ"])).toBeNull();
  });

  it("keeps the kind of item in a title that is cut at 80 characters", () => {
    const long = "Cross ".repeat(13).trim();
    const m = matchCategory(long);
    if (m.ok) throw new Error();
    const got = categoryFromShop(long, m, { own: ["リング"], above: [] })!;
    expect(got.titleEn.length).toBeLessThanOrEqual(80);
    expect(got.titleEn).toMatch(/ Ring$/);
  });
});
