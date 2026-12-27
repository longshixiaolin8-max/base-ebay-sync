import { describe, expect, it } from "vitest";
import { foldForSearch, matchesSearch, searchWords } from "./search-text.js";

describe("search text", () => {
  it("folds width, capitals and kana", () => {
    expect(foldForSearch("ＰＳ４　ﾌﾞﾚｽﾚｯﾄ ぶれすれっと")).toBe("ps4 ブレスレット ブレスレット");
    expect(foldForSearch("ぁゖゔ漢字ー々")).toBe("ァヶヴ漢字ー々");
  });

  it("splits a search into words, once each", () => {
    expect(searchWords(" 見本　PS4 ps4 ")).toEqual(["見本", "ps4"]);
    expect(searchWords("　")).toEqual([]);
    expect(searchWords(undefined)).toEqual([]);
  });

  it("needs every word, each in any of the texts, and takes no letter as a wildcard", () => {
    expect(matchesSearch(["見本の本", "base-100000001"], searchWords("0001 本"))).toBe(true);
    expect(matchesSearch(["見本の本", "base-100000001"], searchWords("本 時計"))).toBe(false);
    expect(matchesSearch(["見本の本", null], searchWords("%"))).toBe(false);
    // A word does not run over from one text into the next.
    expect(matchesSearch(["見本", "base"], searchWords("本base"))).toBe(false);
    expect(matchesSearch([null], [])).toBe(true);
  });
});
