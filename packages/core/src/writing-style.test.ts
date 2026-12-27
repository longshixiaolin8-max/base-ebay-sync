import { describe, expect, it } from "vitest";
import { buildBaseDescription, conditionConflict } from "./new-listing.js";
import { detectCondition } from "./rule-listing.js";
import {
  checkLayout,
  fillLayout,
  layoutFields,
  layoutFromSample,
  learnLayout,
  proposeLayouts,
  renderLayout,
  splitDescription,
  statesConditionLine,
} from "./writing-style.js";

/** What the first real listing's description looked like once the answers were tidied. */
const FIRST_LISTING = [
  "ベルトのデザインが施されたバングルです。サイズは約6.5cmです。全体的に使用感があり、細かい傷や変色が見られます。写真にて状態をご確認ください。",
  "",
  "・素材: シルバー925(SV925)",
  "・購入先・確認できるもの: ビンテージ",
  "・サイズ: 内径 約6.5cm",
].join("\n");

describe("splitDescription", () => {
  it("separates the seller's free text from facts under known labels and headings", () => {
    const parts = splitDescription(FIRST_LISTING);
    expect(parts.body).toBe("ベルトのデザインが施されたバングルです。サイズは約6.5cmです。全体的に使用感があり、細かい傷や変色が見られます。写真にて状態をご確認ください。");
    expect(parts.fields).toEqual({ 素材: "シルバー925(SV925)", 補足: "ビンテージ", サイズ: "内径 約6.5cm" });

    const headed = splitDescription("かわいいリングです。\n\n【サイズ】\n11号\n【素材】\nK18\n\n【商品の状態】未使用");
    expect(headed).toEqual({ body: "かわいいリングです。", fields: { サイズ: "11号", 素材: "K18" }, extras: [] });
  });
});

describe("fillLayout", () => {
  const layout = renderLayout({
    style: { kind: "heading", mark: "【】" },
    order: ["本文", "サイズ", "素材", "色", "状態", "付属品", "補足"],
    opening: ["ご覧いただきありがとうございます。"],
  });

  it("writes the description in the shop's layout and drops sections with nothing to say", () => {
    const parts = splitDescription(FIRST_LISTING);
    const out = fillLayout(layout, { ...parts, conditionPhrase: "やや傷や汚れあり" });
    expect(out).toBe(
      [
        "ご覧いただきありがとうございます。",
        "",
        parts.body,
        "",
        "【サイズ】\n内径 約6.5cm",
        "",
        "【素材】\nシルバー925(SV925)",
        "",
        "【状態】\nやや傷や汚れあり",
        "",
        "【補足】\nビンテージ",
      ].join("\n"),
    );
    // No 色 or 付属品: those headings are gone, nothing made up.
    expect(out).not.toMatch(/【色】|【付属品】|\{/);
  });

  it("is the same when tidied twice, and the app's condition line is not added again", () => {
    const once = fillLayout(layout, { ...splitDescription(FIRST_LISTING), conditionPhrase: "やや傷や汚れあり" });
    // The API passes every fixed line of the layout, headings included.
    const fixed = layout.split("\n").map((l) => l.trim()).filter((l) => l && !l.includes("{"));
    const twice = fillLayout(layout, { ...splitDescription(once, fixed), conditionPhrase: "やや傷や汚れあり" });
    // Choosing another grade afterwards replaces the old one instead of adding to it.
    const regraded = fillLayout(layout, { ...splitDescription(once, ["ご覧いただきありがとうございます。"]), conditionPhrase: "傷や汚れあり", conditionPhrases: ["やや傷や汚れあり", "傷や汚れあり"] });
    expect(regraded).toBe(once.replace("【状態】\nやや傷や汚れあり", "【状態】\n傷や汚れあり"));
    expect(twice).toBe(once);
    expect(statesConditionLine(once, "やや傷や汚れあり")).toBe(true);
    expect(buildBaseDescription(once, "minor_marks")).toBe(once);
    // The eBay rules read the same condition from it, and it does not contradict itself.
    expect(detectCondition("", once).condition).toBe("USED_GOOD");
    expect(conditionConflict(once, "minor_marks")).toBeNull();
  });

  it("keeps facts the layout has no place for, and the condition when there is no 状態 section", () => {
    const small = "{本文}\n\n・サイズ：{サイズ}";
    const out = fillLayout(small, { body: "本文です。", fields: { サイズ: "M", 素材: "綿" }, conditionPhrase: "未使用" });
    expect(out).toBe("本文です。\n\n・素材：綿\n\n・サイズ：M");
    // The condition is then added by the app at publish, once.
    expect(buildBaseDescription(out, "new_unused")).toBe(`${out}\n\n【商品の状態】未使用`);
  });

  it("writes label-style layouts on one line each", () => {
    const labels = renderLayout({ style: { kind: "label", bullet: "・", sep: "：" }, order: ["本文", "サイズ", "素材", "状態"] });
    expect(labels).toBe("{本文}\n\n・サイズ：{サイズ}\n・素材：{素材}\n・状態：{状態}");
    const out = fillLayout(labels, { body: "説明", fields: { 素材: "シルバー925(SV925)", 状態: "留め具に小さな傷" }, conditionPhrase: "やや傷や汚れあり" });
    expect(out).toBe("説明\n\n・素材：シルバー925(SV925)\n・状態：やや傷や汚れあり / 留め具に小さな傷");
    expect(statesConditionLine(out, "やや傷や汚れあり")).toBe(true);
  });
});

describe("layoutFromSample (a template the seller pastes)", () => {
  it("turns the seller's own sections into blanks and keeps their shop text as the closing", () => {
    const sample = [
      "ヴィンテージのシルバーリングです。",
      "",
      "■サイズ",
      "13号",
      "■素材",
      "シルバー925",
      "■状態",
      "小傷あり",
      "",
      "■発送について",
      "ゆうパケットで発送します。",
      "",
      "ご質問はお気軽にどうぞ。",
    ].join("\n");
    const learned = layoutFromSample(sample)!;
    expect(learned.layout).toBe("{本文}\n\n■サイズ\n{サイズ}\n\n■素材\n{素材}\n\n■状態\n{状態}");
    expect(learned.closing).toBe("■発送について\nゆうパケットで発送します。\n\nご質問はお気軽にどうぞ。");
    expect(checkLayout(learned.layout)).toEqual([]);
  });

  it("reads label lines too, and says so when there is nothing to learn", () => {
    expect(layoutFromSample("・ブランド：ティファニー\n・サイズ：11号\n・付属品：箱")!.layout).toBe("{本文}\n\n・ブランド：{ブランド}\n・サイズ：{サイズ}\n・付属品：{付属品}");
    expect(layoutFromSample("とても素敵な指輪です。大切に使っていました。")).toBeNull();
  });
});

describe("learnLayout (the shop's own BASE descriptions)", () => {
  it("finds the heading style and the order most descriptions share", () => {
    const d = (body: string, extra = "") => `${body}\n\n【サイズ】\n約20cm\n【素材】\n真鍮${extra}\n【状態】\n美品\n\n送料無料でお届けします。`;
    const learned = learnLayout([d("ネックレスです。"), d("ブレスレットです。", "\n【色】\nゴールド"), d("ピアスです。"), "説明だけの商品です。"])!;
    expect(learned.layout).toBe("{本文}\n\n【サイズ】\n{サイズ}\n\n【素材】\n{素材}\n\n【状態】\n{状態}");
    expect(learned.structured).toBe(3);
  });

  it("learns nothing from too few or unstructured descriptions", () => {
    expect(learnLayout(["a", "b"])).toBeNull();
    expect(learnLayout(["普通の説明です。", "これも説明。", "説明三つ目。"])).toBeNull();
  });
});

describe("proposeLayouts (for a shop with no layout yet)", () => {
  it("gives each shop its own proposals, always the same for that shop", () => {
    const a = proposeLayouts("tenant-a");
    expect(a).toHaveLength(3);
    expect(proposeLayouts("tenant-a")).toEqual(a);
    expect(new Set(a.map((p) => p.layout + p.closing)).size).toBe(3);
    // Over many shops, almost every first proposal differs (the caller also skips ones in use).
    const firsts = new Set(Array.from({ length: 200 }, (_, i) => { const p = proposeLayouts(`t${i}`, 1)[0]!; return p.layout + p.closing + p.ebay; }));
    expect(firsts.size).toBeGreaterThan(190);
    for (const p of a) {
      expect(layoutFields(p.layout)).toContain("本文");
      expect(layoutFields(p.layout)).toContain("状態");
      // Facts only the shop knows are left for it, so the proposal cannot be saved unchanged.
      expect(p.closing).toMatch(/〔発送方法〕/);
      expect(checkLayout(`${p.layout}\n${p.closing}`)[0]).toMatch(/〔 〕/);
      expect(p.ebay).toMatch(/buyer's responsibility/);
      // Not said of every country: eBay makes the seller prepay for some.
      expect(p.ebay).toMatch(/prepa(y|id)/);
      expect(p.ebay).not.toMatch(/[^\x20-\x7e\n〔〕a-z]/i);
    }
  });
});

describe("checkLayout", () => {
  it("names what keeps a layout from being saved", () => {
    expect(checkLayout("")).toEqual(["書き方を入力してください。"]);
    expect(checkLayout("【サイズ】\n{サイズ}")[0]).toMatch(/\{本文\}/);
    expect(checkLayout("{本文}\n{値段}")[0]).toMatch(/使えない差し込み項目.*\{値段\}/);
    expect(checkLayout("{本文} 😊")[0]).toMatch(/絵文字/);
  });
});
