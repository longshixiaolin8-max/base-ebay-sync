import { describe, expect, it } from "vitest";
import { appendBaseTemplate, appendEbayTemplate, baseSideEdit, checkTemplate, mentionsCondition, pickTemplate, stripBaseTemplate, suggestBoilerplate } from "./listing-template.js";

const footer = ["ご覧いただきありがとうございます。", "発送は3営業日以内に行います。", "※即購入OKです。"];

describe("suggestBoilerplate", () => {
  it("finds the lines most of the shop's descriptions share, in the shop's own order", () => {
    const descriptions = [
      ["シルバー925のブレスレットです。", "全長約21cm", ...footer].join("\n"),
      ["PS4 ストリートファイター6", "目立った傷や汚れなし", ...footer].join("\n"),
      ["指輪 13号", ...footer.slice(1)].join("\n"),
      ["ネックレス", ...footer].join("<br>"),
      "単品の説明だけ",
    ];
    const s = suggestBoilerplate(descriptions)!;
    expect(s.lines).toEqual(footer);
    expect(s.counts).toEqual([3, 4, 4]);
    expect(s.descriptions).toBe(5);
  });

  it("leaves out condition words and the condition line, and needs at least 3 products", () => {
    const d = ["新品未使用です。", "【商品の状態】未使用", "送料無料でお届けします。"].join("\n");
    expect(suggestBoilerplate([d, d, d])!.lines).toEqual(["送料無料でお届けします。"]);
    expect(suggestBoilerplate([d, d])).toBeNull();
    expect(suggestBoilerplate(["a", "b", "c"])).toBeNull();
  });
});

describe("checkTemplate", () => {
  it("accepts shop notes and refuses condition words, emoji on BASE and non-English on eBay", () => {
    expect(checkTemplate("base", footer.join("\n"))).toEqual([]);
    expect(checkTemplate("base", "")).toHaveLength(1);
    expect(checkTemplate("base", "新品です")[0]).toContain("状態");
    expect(checkTemplate("base", "よろしく😊")[0]).toContain("絵文字");
    expect(checkTemplate("ebay", "Ships from Japan. Thank you!")).toEqual([]);
    expect(checkTemplate("ebay", "日本から発送")[0]).toContain("英語");
    expect(checkTemplate("ebay", "x".repeat(2001))[0]).toContain("2000文字");
    expect(mentionsCondition("ジャンク品")).toBe(true);
    // A proposal's blanks for the shop's own facts must be filled before saving.
    expect(checkTemplate("base", "〔発送方法〕で発送します。")[0]).toContain("〔発送方法〕");
    expect(checkTemplate("ebay", "Ships within 〔handling days〕 days.")).toEqual([
      "〔handling days〕を注文から発送までの日数を数字で(例: 3)に書き換えてください。〔 〕の記号も消してください(お店の名前を入れる場所ではありません)。",
    ]);
    // The first real try: the words inside were deleted but the marks were left.
    const left = checkTemplate("ebay", "Ships from Japan with tracking by 〔〕, within 〔handling days〕 business days.")[0]!;
    expect(left).toContain("中身のない〔〕");
    expect(left).toContain("〔handling days〕");
    expect(checkTemplate("ebay", "Ships from Japan with tracking by Japan Post EMS, within 3 business days.")).toEqual([]);
  });
});

describe("appending", () => {
  it("adds the BASE template once, at the end", () => {
    const t = footer.join("\n");
    const once = appendBaseTemplate("説明", t);
    expect(once).toBe(`説明\n\n${t}`);
    expect(appendBaseTemplate(once, t)).toBe(once);
    expect(appendBaseTemplate("", t)).toBe(t);
    expect(appendBaseTemplate("説明", null)).toBe("説明");
  });

  it("adds the eBay template as escaped HTML and replaces an earlier one", () => {
    const first = appendEbayTemplate("<p>Item</p>", "Ships from Japan.\nThank you <3\n\nQuestions welcome.");
    expect(first).toBe("<p>Item</p><!-- shop-template --><hr><p>Ships from Japan.<br>Thank you &lt;3</p><p>Questions welcome.</p><!-- /shop-template -->");
    const second = appendEbayTemplate(first, "New text");
    expect(second).toBe("<p>Item</p><!-- shop-template --><hr><p>New text</p><!-- /shop-template -->");
    expect(appendEbayTemplate(second, "")).toBe("<p>Item</p>");
  });

  it("picks the category's own template, else the general one", () => {
    const ts = [
      { ebayCategoryId: "", body: "general" },
      { ebayCategoryId: "139973", body: "games" },
    ];
    expect(pickTemplate(ts, "139973")!.body).toBe("games");
    expect(pickTemplate(ts, "1")!.body).toBe("general");
    expect(pickTemplate(ts, null)!.body).toBe("general");
    expect(pickTemplate([], "1")).toBeNull();
  });
});

describe("baseSideEdit", () => {
  const T = "【発送について】\nゆうパケットで発送します。";
  const product = { title: "バングル", descriptionJa: "説明です。\n\n【商品の状態】新品・未開封", priceJpy: 98600 };

  it("finds nothing when BASE holds what was sent, template and line endings aside", () => {
    expect(baseSideEdit(product, { title: "バングル", descriptionHtml: appendBaseTemplate(product.descriptionJa, T), priceJpy: 98600 }, T)).toBeNull();
    expect(baseSideEdit(product, { title: "バングル ", descriptionHtml: "説明です。 \r\n\r\n【商品の状態】新品・未開封", priceJpy: 98600 }, T)).toBeNull();
  });

  it("returns only the fields changed on BASE, the description without the template", () => {
    const item = { title: "バングル", descriptionHtml: appendBaseTemplate("説明です。\n\n【商品の状態】やや傷や汚れあり", T), priceJpy: 89000 };
    expect(baseSideEdit(product, item, T)).toEqual({ descriptionJa: "説明です。\n\n【商品の状態】やや傷や汚れあり", priceJpy: 89000 });
  });

  it("keeps a template the seller moved into the middle (it is then the seller's text)", () => {
    expect(stripBaseTemplate(`${T}\n\n説明です。`, T)).toBe(`${T}\n\n説明です。`);
    expect(stripBaseTemplate(`説明です。\r\n\r\n${T}\n`, T)).toBe("説明です。");
  });
});
