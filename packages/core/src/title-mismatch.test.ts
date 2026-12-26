import { describe, expect, it } from "vitest";
import { describesAnotherProduct, otherProductNames } from "./title-mismatch.js";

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

  it("does not take headings, colours or places written in English for another item", () => {
    const real = "純銀（含有率92.5%シルバー）です。\n⚫︎ condition\n軽研磨仕上げ\n\nカラー : silver\nサイズ : 全長約21.5cm\n\nMexico";
    expect(otherProductNames("ボールビーズブレスレット", real)).toEqual([]);
  });

  it("does not take a sentence about the item for another item's name", () => {
    const ordinary = [
      "動作とディスク裏面の傷は未確認です。箱なし", "クリックポストで発送します", "リサイクルショップで購入しました", "エアコンの効いた部屋で保管しています", "オプションはありません",
      "発送: ヤマト運輸 ネコポス", "ディスク、ケース、ブックレット", "デッドストックです", "iPhoneで撮影しています", "マンションの一室で保管", "ノークレームノーリターン",
    ];
    for (const d of ordinary) {
      expect(otherProductNames("ストリートファイター", d), d).toEqual([]);
      expect(describesAnotherProduct("ストリートファイター", d), d).toBe(false);
    }
  });

  it.each([
    ["バイオハザード RE:4 PS5", "バイオハザード"],
    ["商品名：ドラゴンクエスト", "ドラゴンクエスト"],
    ["美品です。\nポケモンケースです", "ポケモンケース"],
    ["箱なし。NARUTO", "NARUTO"],
  ])("still finds the name in %s", (description, name) => {
    expect(otherProductNames("ストリートファイター", description)).toContain(name);
  });

  it("does not take a list of search words for the item's name", () => {
    expect(otherProductNames("バングル", "キーワード: Mexico / Taxco / Hopi")).toEqual([]);
  });

  it("says nothing about a title that names nothing", () => {
    expect(otherProductNames("新品 美品", "SEKIRO ps4")).toEqual([]);
  });
});

describe("describesAnotherProduct", () => {
  it("is sure only when the title is nothing but a name", () => {
    expect(describesAnotherProduct("ストリートファイター", "SEKIRO ps4")).toBe(true);
    expect(describesAnotherProduct("ストリートファイター", "ストリートファイター6 PS4")).toBe(false);
    expect(describesAnotherProduct("花柄ワンピース", "ZARA Lサイズ 美品")).toBe(false);
    expect(describesAnotherProduct("レザーバッグ", "COACH 目立った傷なし")).toBe(false);
  });
});
