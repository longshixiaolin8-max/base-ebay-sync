import { BUILTIN_GLOSSARY } from "./listing-glossary.js";
import { describe, expect, it } from "vitest";
import { evaluateAutoPublish } from "./auto-publish.js";
import {
  analyzeProduct,
  assembleRuleListing,
  categoryKey,
  detectCondition,
  extractSpecs,
  matchCategory,
  pickSuggestedCategory,
  translateJa,
  type RuleSourceProduct,
} from "./rule-listing.js";

const bracelet: RuleSourceProduct = {
  titleJa: "ボールビーズブレスレット",
  descriptionJa:
    "純銀（含有率92.5%シルバー）でできているため、特殊な状況下を除きサビはほとんど起きません。\n" +
    "⚫︎ condition\n軽研磨仕上げ、煮沸消毒済みです。\nヴィンテージ品のため、小傷や経年による風合いがございます。\n\n" +
    "カラー : silver\nサイズ : 全長約21.5cm\n重さ : 約16.65g\n\nMexico",
  brand: null,
  material: null,
  sizeLabel: null,
  priceJpy: 56000,
  imageCount: 6,
};

describe("translateJa", () => {
  it("translates glossary words longest-first and passes ASCII through", () => {
    expect(translateJa("【送料無料】シルバー925 ボールビーズブレスレット").words).toEqual(["Silver", "925", "Ball", "Bead", "Bracelet"]);
    expect(translateJa("Ｔシャツ メンズ").words).toEqual(["T-Shirt", "Men's"]);
  });

  it("reads 〜カラー as a colour, never as the metal", () => {
    expect(translateJa("ベルトモチーフ バングル シルバーカラー")).toEqual({ words: ["Belt", "Motif", "Bangle", "Silver Tone"], untranslated: [] });
    expect(translateJa("ゴールドカラー リング").words).toEqual(["Gold Tone", "Ring"]);
  });

  it("reports Japanese it cannot translate instead of guessing", () => {
    const t = translateJa("ネクタイ");
    expect(t.untranslated.length).toBeGreaterThan(0);
  });

  it("never reads a known compound as its single-character parts", () => {
    expect(translateJa("白金リング").words).toEqual(["Platinum", "Ring"]);
    expect(translateJa("青銅の花瓶").words).toEqual(["Bronze", "Vase"]);
  });
});

describe("detectCondition", () => {
  it("reads used grades from the merchant's own wording, most cautious first", () => {
    expect(detectCondition("", "ヴィンテージ品のため、小傷や経年による風合いがございます。").condition).toBe("USED_VERY_GOOD");
    expect(detectCondition("", "目立った傷や汚れなし。使用感あり").condition).toBe("USED_GOOD");
  });

  it("distinguishes new, unused and near-new", () => {
    expect(detectCondition("新品 Tシャツ", "").condition).toBe("NEW");
    expect(detectCondition("", "未使用品です").condition).toBe("NEW_OTHER");
    expect(detectCondition("", "新品同様の状態です").condition).toBe("USED_EXCELLENT");
  });

  it("reads second-hand clothing and bare signs of use", () => {
    expect(detectCondition("古着 デニムジャケット", "").condition).toBe("USED_EXCELLENT");
    expect(detectCondition("古着", "使用感、色落ちがあります。").condition).toBe("USED_GOOD");
  });

  it("does not take a negation as a statement", () => {
    expect(detectCondition("", "新品ではありません")).toMatchObject({ condition: null, gap: "condition_not_stated" });
  });

  it("refuses contradictions and silence instead of picking one", () => {
    expect(detectCondition("新品", "中古です")).toMatchObject({ condition: null, gap: "ambiguous_condition" });
    expect(detectCondition("SEKIRO", "SEKIRO ps4")).toMatchObject({ condition: null, gap: "condition_not_stated" });
  });
});

describe("extractSpecs", () => {
  it("reads labelled lines and leaves untranslatable values out", () => {
    const { facts, skipped } = extractSpecs("素材：シルバー\nカラー : silver\nサイズ : 全長約21.5cm\n重さ : 約16.65g\n色：くすみ系");
    expect(facts).toMatchObject({ material: "Silver", color: "silver", size: "Length approx. 21.5cm", weight: "approx. 16.65g" });
    expect(skipped).toEqual([]); // 色 was already filled by カラー
    expect(extractSpecs("素材：謎の素材").skipped).toEqual(["素材"]);
  });
});

describe("matchCategory", () => {
  it("recognizes one item type and builds a stable eBay query", () => {
    const m = matchCategory("Silver Ball Bead Bracelet");
    expect(m).toMatchObject({ ok: true, query: "silver bracelet" });
    if (m.ok) expect(categoryKey(m)).toBe("bracelet|");
  });

  it("lets longer phrases win (pocket watch is not a wristwatch)", () => {
    expect(matchCategory("Antique Pocket Watch")).toMatchObject({ ok: true, rule: { id: "pocket_watch" } });
    expect(matchCategory("Clip-on Earrings Pearl")).toMatchObject({ ok: true, rule: { id: "earrings" } });
  });

  it("treats two item types as ambiguous and clothing without a department as unknown", () => {
    expect(matchCategory("Ring Necklace")).toMatchObject({ ok: false, gap: "ambiguous_category" });
    expect(matchCategory("Cotton T-Shirt")).toMatchObject({ ok: false, gap: "no_category_rule" });
    expect(matchCategory("Men's Cotton T-Shirt")).toMatchObject({ ok: true, department: "Men", query: "men's t-shirt" });
  });
});

describe("pickSuggestedCategory", () => {
  it("accepts only an eBay suggestion of the matched type and department", () => {
    const m = matchCategory("Women's Cotton T-Shirt");
    if (!m.ok) throw new Error("expected match");
    const picked = pickSuggestedCategory(m, [
      { ebayCategoryId: "1", label: "T-Shirts", path: "Clothing, Shoes & Accessories > Men > Men's Clothing > Shirts" },
      { ebayCategoryId: "2", label: "Tops", path: "Clothing, Shoes & Accessories > Women > Women's Clothing" },
    ]);
    expect(picked?.ebayCategoryId).toBe("2");
    expect(pickSuggestedCategory(m, [{ ebayCategoryId: "3", label: "Fabric", path: "Crafts" }])).toBeNull();
  });
});

describe("analyzeProduct + assembleRuleListing", () => {
  it("builds a complete draft for the production bracelet without AI", () => {
    const a = analyzeProduct(bracelet);
    expect(a.gaps).toEqual([]);
    expect(a.titleEn).toBe("Ball Bead Bracelet");
    expect(a.category).toMatchObject({ ok: true, query: "sterling silver bracelet" });
    expect(a.itemSpecifics).toMatchObject({ Metal: "Sterling Silver", "Metal Purity": "925", Color: "silver", Size: "Length approx. 21.5cm" });

    const r = assembleRuleListing(bracelet, a, { ebayCategoryId: "123", label: "Bracelets" }, ["Brand", "Metal"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.listing.condition).toBe("USED_VERY_GOOD");
    expect(r.listing.itemSpecifics.Brand).toBe("Unbranded"); // eBay's own standard placeholder
    expect(r.listing.confidenceFlags).toMatchObject({ condition: "confirmed", authenticity: "uncertain", brand: "unknown" });
    expect(r.listing.descriptionHtmlEn).toContain("<li>Metal: Sterling Silver</li>");
    expect(r.listing.descriptionHtmlEn).toContain("Original description (Japanese)");
    expect(r.listing.descriptionHtmlEn).not.toMatch(/authentic|genuine/i);
  });

  it("passes the merchant's auto-publish conditions like an equivalent AI draft", () => {
    const a = analyzeProduct(bracelet);
    const r = assembleRuleListing(bracelet, a, { ebayCategoryId: "123", label: "Bracelets" }, []);
    if (!r.ok) throw new Error("expected listing");
    const decision = evaluateAutoPublish(
      { enabled: true, acknowledgedListingFees: true, minPriceJpy: null, maxPriceJpy: null, maxPerDay: 50, allowSellerStatedBrands: false },
      { product: { priceJpy: bracelet.priceJpy, title: bracelet.titleJa, descriptionJa: bracelet.descriptionJa, brand: null }, draft: r.listing },
    );
    expect(decision).toEqual({ publish: true });
  });

  it("holds a product whose required facts are missing, listing every gap", () => {
    const game: RuleSourceProduct = { titleJa: "SEKIRO", descriptionJa: "SEKIRO ps4", brand: null, material: null, sizeLabel: null, priceJpy: 5000, imageCount: 3 };
    const a = analyzeProduct(game);
    const r = assembleRuleListing(game, a, null, null);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.gaps).toEqual(expect.arrayContaining(["condition_not_stated", "no_category_rule"]));
  });

  it("reports eBay-required aspects it cannot fill instead of inventing them", () => {
    const a = analyzeProduct(bracelet);
    const r = assembleRuleListing(bracelet, a, { ebayCategoryId: "123", label: "Bracelets" }, ["Brand", "Type", "Main Stone"]);
    expect(r).toMatchObject({ ok: false, gaps: ["missing_required_aspects"], missingAspects: ["Type", "Main Stone"] });
  });

  it("fills the rest from the BASE text only when the merchant opted in to estimates", () => {
    const real: RuleSourceProduct = {
      ...bracelet,
      descriptionJa:
        bracelet.descriptionJa +
        "\n⚫︎ comment\nシルバービーズにブラックのアクセントが映える、落ち着いた表情のヴィンテージブレスレット。クロスチャームがさりげない存在感を添えます。\n" +
        "Mexico / Taxco / vintage / ITALY / バングル / チェーン / 天然石 / ターコイズ / etc",
    };
    // Illustrative lists in eBay's shape (the live ones come from the Taxonomy API).
    const specs = [
      { name: "Type", required: true, selectionOnly: true, multi: false, values: ["Bangle", "Beaded", "Chain", "Charm", "Cuff"] },
      { name: "Main Stone", required: true, selectionOnly: false, multi: false, values: ["Amethyst", "Turquoise", "No Stone"] },
      { name: "Style", required: true, selectionOnly: false, multi: false, values: ["Beaded", "Boho", "Statement"] },
    ];
    const a = analyzeProduct(real);
    const cat = { ebayCategoryId: "261988", label: "Bracelets & Charms" };
    const off = assembleRuleListing(real, a, cat, ["Brand", "Type", "Main Stone", "Style"], { specs });
    expect(off).toMatchObject({ ok: false, missingAspects: ["Main Stone"] });

    const on = assembleRuleListing({ ...real, estimateAspects: true }, a, cat, ["Brand", "Type", "Main Stone", "Style"], { specs });
    expect(on.ok).toBe(true);
    if (!on.ok) return;
    // The keyword line ("ターコイズ", "バングル") is not read as a statement about the item.
    expect(on.listing.itemSpecifics).toMatchObject({ Type: "Beaded", Style: "Beaded", "Main Stone": "No Stone" });
    expect(on.listing.reviewNotes.join(" ")).toContain("estimated from the BASE text");
  });

  it("keeps an untranslatable title or brand out of eBay", () => {
    const a = analyzeProduct({ ...bracelet, titleJa: "くすみカラーのブレスレット", brand: "ヨシノヤ工房" });
    expect(a.gaps).toEqual(expect.arrayContaining(["untranslated_title", "untranslated_brand"]));
    expect(a.titleEn).toBeNull();
  });

  it("never writes a brand twice and spells katakana brands the fixed way", () => {
    expect(analyzeProduct({ ...bracelet, titleJa: "TIFFANY&Co. シルバー925 リング", brand: "TIFFANY&Co." }).titleEn).toBe("Tiffany & Co. Silver 925 Ring");
    expect(analyzeProduct({ ...bracelet, titleJa: "ネックレス", brand: "ティファニー" })).toMatchObject({ titleEn: "Tiffany & Co. Necklace", confidence: { brand: true } });
  });

  it("states real leather without a word the auto-publish gate reads as an authenticity claim", () => {
    expect(translateJa("本革 長財布").words).toEqual(["Real Leather", "Long Wallet"]);
  });

  it("puts an ASCII brand in front of the title and marks it as stated", () => {
    const a = analyzeProduct({ ...bracelet, titleJa: "シルバー925 リング 11号", brand: "TIFFANY&Co." });
    expect(a.titleEn).toBe("TIFFANY&Co. Silver 925 Ring 11 (JP Size)");
    expect(a.confidence.brand).toBe(true);
  });
});

describe("a used game as the seller wrote it", () => {
  const p: RuleSourceProduct = {
    titleJa: "ストリートファイター6 PS4",
    descriptionJa: "PS4用ソフトです。\n動作とディスク裏面の傷は未確認です。\n\n【商品の状態】目立った傷や汚れなし",
    brand: null, material: null, sizeLabel: null, priceJpy: 5000, imageCount: 2, estimateAspects: true,
  };
  const spec = (name: string, values: string[]) => ({ name, required: true, selectionOnly: false, multi: false, values });
  const specs = [spec("Platform", ["Sony PlayStation 5", "Sony PlayStation 4", "Nintendo Switch"]), spec("Game Name", ["Street Fighter 6", "Street Fighter V"])];

  it("names the console as eBay does and tells the buyer what was not checked", () => {
    const a = analyzeProduct(p, { ...BUILTIN_GLOSSARY, ストリートファイター: "Street Fighter" });
    const r = assembleRuleListing(p, a, { ebayCategoryId: "139973", label: "Video Games" }, specs.map((s) => s.name), { specs, merchant: null });
    if (!r.ok) throw new Error(r.gaps.join());
    expect(r.listing.itemSpecifics).toMatchObject({ Platform: "Sony PlayStation 4", "Game Name": "Street Fighter 6" });
    expect(r.listing.descriptionHtmlEn).toContain("<li>Seller's notes: Operation has not been tested. The disc surface has not been checked for scratches.</li>");
  });
});
