import { matchesSearch, searchWords } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { matchesTyped } from "./search-text";

describe("matchesTyped", () => {
  it("answers the same as the server's search", () => {
    const texts = ["見本ゲーム６ PS4 ソフト", "base-100000001"];
    const answers = ["ＰＳ４", "げーむ6", "ソフト　見本", "%", "base_1", "見本 時計", "", " 　"].map((typed) => {
      expect(matchesTyped(texts, typed)).toBe(matchesSearch(texts, searchWords(typed)));
      return matchesTyped(texts, typed);
    });
    expect(answers).toEqual([true, true, true, false, false, false, true, true]);
  });
});
