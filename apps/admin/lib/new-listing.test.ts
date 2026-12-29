import { readFileSync } from "node:fs";
import { NEW_LISTING_CONDITIONS, NEW_LISTING_MAX_PHOTOS, NEW_LISTING_TARGETS } from "@ai-ec/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase-client", () => ({ getSupabaseClient: () => ({}) }));
const { answersHeldText, partialLines, answerLines, appendAnswers, CONDITIONS, CONDITION_PHRASES, conditionInDescription, withCondition, defaultTarget, fillEmptyFromDraft, missingChannels, fitSize, inBatches, MAX_PHOTOS, photoDraftCacheKey, problemsText, publishProgressText, TARGETS } = await import(
  "./new-listing"
);

describe("new listing screen helpers", () => {
  it("offers exactly the conditions and targets the server accepts", () => {
    expect(CONDITIONS.map((c) => [c.key, c.label])).toEqual(NEW_LISTING_CONDITIONS.map((c) => [c.key, c.label]));
    expect(CONDITIONS.map((c) => CONDITION_PHRASES[c.key])).toEqual(NEW_LISTING_CONDITIONS.map((c) => c.phrase));
    expect(TARGETS.map((t) => t.key).sort()).toEqual([...NEW_LISTING_TARGETS].sort());
    expect(MAX_PHOTOS).toBe(NEW_LISTING_MAX_PHOTOS);
  });

  it("shrinks to 1600px on the longest side and never enlarges", () => {
    expect(fitSize(4032, 3024)).toEqual({ width: 1600, height: 1200 });
    expect(fitSize(3024, 4032)).toEqual({ width: 1200, height: 1600 });
    expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("runs work a few at a time and covers every item once", async () => {
    let running = 0;
    let peak = 0;
    const seen: number[] = [];
    await inBatches([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      seen.push(n);
      running--;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("says where publishing got to", () => {
    expect(publishProgressText({ status: "continuing", imagesAdded: 2, photoCount: 5 }, 5)).toContain("2 / 5");
    expect(publishProgressText({ status: "published", productId: "p", ebay: "drafting" }, 3)).toContain("確認待ち");
    expect(publishProgressText({ status: "published", productId: "p", ebay: "not_requested" }, 3)).toContain("写真 3 枚");
    expect(publishProgressText({ status: "continuing", imagesAdded: 1, photoCount: 4 }, 4, "ebay")).toBe("写真を eBay に送っています(1 / 4 枚)…");
    expect(publishProgressText({ status: "published", productId: "p", ebay: "drafting" }, 4, "ebay")).not.toContain("BASE");
    expect(publishProgressText(null, 4, "ebay")).not.toContain("BASE");
  });

  it("fills only the fields the seller left empty with the photo draft", () => {
    const draft = { titleJa: " PS4 ストリートファイター6 ", descriptionJa: "PS4用ソフトです。" };
    expect(fillEmptyFromDraft({ titleJa: "", descriptionJa: "  ", price: "3500" }, draft)).toEqual({
      titleJa: "PS4 ストリートファイター6",
      descriptionJa: "PS4用ソフトです。",
      price: "3500",
    });
    expect(fillEmptyFromDraft({ titleJa: "自分の名前", descriptionJa: "自分の説明" }, draft)).toEqual({ titleJa: "自分の名前", descriptionJa: "自分の説明" });
    expect(fillEmptyFromDraft({ titleJa: "", descriptionJa: "" }, { titleJa: "", descriptionJa: "" })).toEqual({ titleJa: "", descriptionJa: "" });
  });

  it("adds the seller's answers to the description as lines, in code, once each", () => {
    const answers = [
      { field: "size", answer: " 全長 18cm " },
      { field: "brand", answer: "" },
      { field: "accessories_note", answer: "箱\nあり" },
    ];
    expect(appendAnswers("シルバーのブレスレットです。\n", answers)).toBe("シルバーのブレスレットです。\n\n・サイズ: 全長 18cm\n・補足: 箱 あり");
    expect(appendAnswers("", [{ field: "condition", answer: "動作確認済み" }])).toBe("・状態: 動作確認済み");
    const once = appendAnswers("説明", [{ field: "size", answer: "M" }]);
    expect(appendAnswers(once, [{ field: "size", answer: "M" }])).toBe(once);
    expect(appendAnswers("説明", [{ field: "size", answer: "  " }])).toBe("説明");
  });

  it("writes the first real listing's answers the way shoppers read them", () => {
    // What was typed on 2026-12-21, with the questions the panel showed.
    const answers = [
      { field: "brand", question: "ブランド名がわかれば教えてください（タグやロゴの写真があれば追加してください）。", answer: "925ある" },
      { field: "material", question: "素材がわかれば教えてください。", answer: "925" },
      { field: "authenticity", question: "正規品であることを確認できるもの（購入店・レシート・シリアル番号など）はありますか？", answer: "ビンテージ" },
      { field: "function", question: "留め具はきちんと閉まりますか？", answer: "はい" },
      { field: "condition", question: "写真に写っていない傷・汚れ・におい・動作の不具合はありますか？", answer: "ない" },
    ];
    expect(answerLines(answers)).toEqual({
      lines: ["・素材: シルバー925(SV925)", "・購入先・確認できるもの: ビンテージ", "・写真に写っていない傷・汚れ・におい・動作の不具合: なし"],
      unclear: ["留め具はきちんと閉まりますか？"],
    });
    for (const hallmark of ["SV925", "silver925", "シルバー925", "925刻印あり", "スターリングシルバー", "ｓｖ９２５"]) {
      expect(answerLines([{ field: "material", answer: hallmark }]).lines).toEqual(["・素材: シルバー925(SV925)"]);
    }
    expect(answerLines([{ field: "function", question: "動作確認はしましたか？", answer: "はい" }]).lines).toEqual(["・動作確認: 済み"]);
    // A number that is not a hallmark stays as typed.
    expect(answerLines([{ field: "size", answer: "925mm" }]).lines).toEqual(["・サイズ: 925mm"]);
  });

  it("keys a kept draft by the listing and its photos, so new photos ask again", () => {
    expect(photoDraftCacheKey("l1", ["a.jpg", "b.jpg"])).not.toBe(photoDraftCacheKey("l1", ["a.jpg"]));
  });
});

describe("出品先 by connected channels", () => {
  it("starts on the channel the seller actually uses", () => {
    expect(defaultTarget({ base: true, ebay: false })).toBe("base");
    expect(defaultTarget({ base: false, ebay: true })).toBe("ebay");
    expect(defaultTarget({ base: true, ebay: true })).toBe("both");
    expect(defaultTarget(null)).toBe("both");
  });

  it("names the channels a target still needs", () => {
    expect(missingChannels("both", { base: true, ebay: false })).toEqual(["eBay"]);
    expect(missingChannels("base", { base: true, ebay: false })).toEqual([]);
    expect(missingChannels("ebay", { base: true, ebay: false })).toEqual(["eBay"]);
    expect(missingChannels("ebay", null)).toEqual([]);
  });
});

describe("「BASE と eBay」 sent to each site", () => {
  it("says which site is through and why the other is not", () => {
    const r = { status: "partial" as const, productId: "p", base: { state: "done" as const }, ebay: { state: "waiting" as const, message: "eBay が接続されていません。" } };
    expect(partialLines(r)).toEqual(["BASE: 出品しました。", "eBay: 待機中です。eBay が接続されていません。"]);
    expect(publishProgressText(r, 1, "both")).toContain("BASE: 出品しました。");
    expect(publishProgressText({ status: "continuing", imagesAdded: 3, photoCount: 4 }, 2, "both")).toContain("BASE と eBay");
  });
});

describe("the condition line, changed from the product page", () => {
  const bangle = "ベルトのデザインのバングルです。全体的に使用感があります。\n\n・素材: 925\n\n【商品の状態】新品・未開封";

  it("reads the condition the description states", () => {
    expect(conditionInDescription(bangle)).toBe("new_sealed");
    expect(conditionInDescription("説明だけ")).toBeNull();
    expect(conditionInDescription("【商品の状態】ジャンク品・動作未確認")).toBe("junk");
  });

  it("replaces the line, once, at the end, leaving the rest as written", () => {
    const fixed = withCondition(bangle, "minor_marks");
    expect(fixed).toBe("ベルトのデザインのバングルです。全体的に使用感があります。\n\n・素材: 925\n\n【商品の状態】やや傷や汚れあり");
    expect(conditionInDescription(fixed)).toBe("minor_marks");
    expect(withCondition(fixed, "minor_marks")).toBe(fixed);
    expect(withCondition("説明だけ", "marks")).toBe("説明だけ\n\n【商品の状態】傷や汚れあり");
  });
});

describe("what stops a listing, said next to the button", () => {
  it("names each place once, from the top of the form down, and nothing when all is well", () => {
    const p = (field: "photos" | "titleJa" | "conditionKey" | "priceJpy") => ({ field, message: "x" });
    expect(problemsText([p("priceJpy"), p("conditionKey"), p("conditionKey"), p("photos")])).toBe("まだ出品していません。ここを確かめてください: 写真・商品の状態・価格");
    expect(problemsText([])).toBeNull();
  });
});

describe("answers typed for the photo questions and not put in the description", () => {
  it("stop the button with what to do next, by the name on that button", () => {
    expect(answersHeldText("added", "出品する")).toContain("もう一度「出品する」");
    expect(answersHeldText("unclear", "出品する")).toMatch(/書き直すか、消して/);
  });

  // Every screen with these questions has a button that lists or saves: it has to ask for them first.
  it("are asked for by every page that shows the questions", () => {
    for (const page of ["../app/products/new/page.tsx", "../components/products/ProductEditPanel.tsx"]) {
      const text = readFileSync(new URL(page, import.meta.url), "utf8");
      expect(text, page).toMatch(/pendingAnswers\.current\(\)/);
      expect(text, page).toContain("pending={pendingAnswers}");
    }
  });
});
