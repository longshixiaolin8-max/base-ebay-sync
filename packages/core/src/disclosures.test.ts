import { describe, expect, it } from "vitest";
import { sellerDisclosures, withDisclosures } from "./disclosures.js";

const said = (ja: string) => sellerDisclosures("商品", ja);

describe("what the seller discloses", () => {
  it.each([
    ["動作とディスク裏面の傷は未確認です。", ["Operation has not been tested.", "The disc surface has not been checked for scratches."]],
    ["動作確認はしておりません", ["Operation has not been tested."]],
    ["動作確認済みです", ["Tested and working."]],
    ["動作確認済みではありません", []],
    ["特典のコードの紙が入っていますが、有効期限（2024年6月3日）が過ぎているため使えません。", ["The included code can no longer be used (expired or already redeemed)."]],
    ["箱なし、説明書はありません", ["No box.", "No manual."]],
    ["裾に小さなシミがあります。", ["The item has some stains."]],
    ["全体に傷や汚れ、サビがございます", ["The item has some scratches, dirt marks, rust."]],
    ["【商品の状態】やや傷や汚れあり", ["The item has some scratches, dirt marks."]],
  ])("%s", (ja, en) => expect(said(ja)).toEqual(en));

  it("says nothing of flaws that are denied, asked about or only possible", () => {
    for (const ja of ["目立った傷や汚れなし", "傷はありません", "大きな汚れはございません", "傷がありましたらご連絡ください", "ピアス穴があります", "箱付きです", "電源コードは海外では使えません", "未使用の特典コードです。期限は切れていません", "シリアルコードは使用済みではありません", "電池切れの場合は交換してください", "状態は写真をご覧ください", "小傷や経年による風合いがございます"]) {
      expect(said(ja), ja).toEqual([]);
    }
  });

  it("adds to an AI's text only what it does not already say", () => {
    expect(withDisclosures("<ul><li>Used</li></ul><p>No box.</p>", ["No box.", "No manual."])).toBe("<ul><li>Used</li><li>Seller's notes: No manual.</li></ul><p>No box.</p>");
    expect(withDisclosures("<p>x</p>", [])).toBe("<p>x</p>");
  });
});
