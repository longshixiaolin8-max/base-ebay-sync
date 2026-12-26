import { describe, expect, it } from "vitest";
import { otherProductNames } from "./title-mismatch.js";

describe("otherProductNames", () => {
  it("finds a description about another product", () => {
    expect(otherProductNames("ストリートファイター", "SEKIRO ps4")).toEqual(["SEKIRO"]);
    expect(otherProductNames("シルバーリング", "ポケモンカードのセットです")).toEqual(["ポケモンカード"]);
  });

  it.each([
    ["the same word", "ストリートファイター6", "PS5 ストリートファイターです。Capcom"],
    ["part of the word", "ボールビーズブレスレット", "Taxco製のブレスレットです"],
    ["another word for the same thing", "リング 18号", "Tiffany の指輪です"],
    ["the same kanji", "招き猫の置物", "Kutani の猫の置物"],
    ["the same Latin word, whatever the case", "NIKE スニーカー", "Nike Dunk"],
  ])("says nothing when both have %s", (_, title, description) => {
    expect(otherProductNames(title, description)).toEqual([]);
  });

  it("says nothing when the description names nothing of its own", () => {
    for (const d of ["", "美品です。送料無料", "シルバー925 サイズ: 18cm", "状態は写真をご覧ください", "https://example.com/sekiro", "<strong>美品</strong>です", "Size: 18cm / Made in Japan"]) {
      expect(otherProductNames("ストリートファイター", d)).toEqual([]);
    }
  });

  it("does not take a list of search words for the item's name", () => {
    expect(otherProductNames("バングル", "キーワード: Mexico / Taxco / Hopi")).toEqual([]);
  });

  it("says nothing about a title that names nothing", () => {
    expect(otherProductNames("新品 美品", "SEKIRO ps4")).toEqual([]);
  });
});
