import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { analyzeProductPhotos, buildPhotoAnalysisPrompt, checkPhotoAnalysis, PHOTO_ANALYSIS_MAX_IMAGES, PhotoAnalysisValidationError, publicPhotoImage } from "./photo-analysis.js";

const photo = (name: string) =>
  new Uint8Array(readFileSync(join(__dirname, "..", "..", "core", "src", "__fixtures__", "images", name)));

const fact = (value: string | null, evidence: "label" | "seller" | "appearance" | "none") => ({ value, evidence, source: null });

function answer(over: Record<string, unknown> = {}) {
  return {
    facts: {
      itemType: fact("ブレスレット", "appearance"),
      brand: fact("Tiffany", "appearance"),
      model: fact(null, "none"),
      color: fact("シルバー", "appearance"),
      material: fact("Silver", "appearance"),
      size: fact(null, "none"),
      condition: { grade: "used_good", evidence: "appearance", visibleFlaws: ["小さな擦れ"] },
    },
    observationsJa: ["銀色のチェーン"],
    baseTitleJa: "Tiffany シルバー ブレスレット",
    baseDescriptionJa: "Tiffany のブレスレットです。",
    ebayTitleEn: "Tiffany Silver Chain Bracelet",
    ebayDescriptionEn: "A Tiffany bracelet in silver tone.",
    questionsJa: [],
    ...over,
  };
}

describe("buildPhotoAnalysisPrompt", () => {
  it("strips location data before a photo goes into the prompt", () => {
    const { prompt, skippedPhotos } = buildPhotoAnalysisPrompt({ photos: [photo("meta-gps-orient6.jpg")] });
    expect(skippedPhotos).toBe(0);
    expect(prompt.images).toHaveLength(1);
    const image = prompt.images[0]!;
    if (!("data" in image)) throw new Error("expected bytes");
    expect(Buffer.from(image.data).includes(Buffer.from("TestCam"))).toBe(false);
    expect(prompt.images[0]!.mimeType).toBe("image/jpeg");
  });

  it("skips photos it cannot clean and caps the number sent", () => {
    const many = Array.from({ length: PHOTO_ANALYSIS_MAX_IMAGES + 2 }, () => photo("photo-480x360.jpg"));
    const r = buildPhotoAnalysisPrompt({ photos: [new Uint8Array([1, 2, 3]), ...many] });
    expect(r.skippedPhotos).toBe(1);
    expect(r.prompt.images).toHaveLength(PHOTO_ANALYSIS_MAX_IMAGES);
    expect(r.overLimit).toBe(2);
  });
});

describe("public photo URLs", () => {
  const BASE_PHOTO = "https://base-ec2.akamaized.net/images/item/origin/1c4cc2f5e99c77570dc9b684a8a84656.jpg";

  it("passes a BASE photo as its URL, so the original is never downloaded here", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { prompt, skippedPhotos } = buildPhotoAnalysisPrompt({ photoUrls: [BASE_PHOTO] });
    expect(prompt.images).toEqual([{ mimeType: "image/jpeg", url: BASE_PHOTO }]);
    expect(skippedPhotos).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("accepts only https photos on a known product-photo host with an image extension", () => {
    expect(publicPhotoImage(BASE_PHOTO.replace(".jpg", ".PNG"))).toMatchObject({ mimeType: "image/png" });
    for (const bad of [
      BASE_PHOTO.replace("https:", "http:"),
      "https://example.com/images/item/origin/a.jpg",
      "https://base-ec2.akamaized.net.example.com/a.jpg",
      "https://user:pw@base-ec2.akamaized.net/a.jpg",
      "https://base-ec2.akamaized.net/images/item/origin/a.heic",
      "https://base-ec2.akamaized.net/images/item/origin/",
      "not a url",
    ]) {
      expect(publicPhotoImage(bad)).toBeNull();
    }
  });

  it("sends a signed link of the app's own photo storage only when the caller names that host", () => {
    const signed = "https://proj.supabase.co/storage/v1/object/sign/listing-photos/t/l/a.jpg?token=abc.def";
    expect(publicPhotoImage(signed)).toBeNull();
    expect(publicPhotoImage(signed, ["proj.supabase.co"])).toEqual({ mimeType: "image/jpeg", url: signed });
    expect(publicPhotoImage(signed.replace("https:", "http:"), ["proj.supabase.co"])).toBeNull();
    const r = buildPhotoAnalysisPrompt({ photoUrls: [signed, "https://other.supabase.co/a.jpg"], photoUrlHosts: ["proj.supabase.co"] });
    expect(r.prompt.images).toEqual([{ mimeType: "image/jpeg", url: signed }]);
    expect(r.skippedPhotos).toBe(1);
  });

  it("skips URLs that are not public product photos and caps uploads and URLs together", () => {
    const uploads = Array.from({ length: PHOTO_ANALYSIS_MAX_IMAGES - 1 }, () => photo("photo-480x360.jpg"));
    const r = buildPhotoAnalysisPrompt({ photos: uploads, photoUrls: ["https://example.com/a.jpg", BASE_PHOTO, BASE_PHOTO] });
    expect(r.skippedPhotos).toBe(1);
    expect(r.prompt.images).toHaveLength(PHOTO_ANALYSIS_MAX_IMAGES);
    expect(r.prompt.images.at(-1)).toEqual({ mimeType: "image/jpeg", url: BASE_PHOTO });
    expect(r.overLimit).toBe(1);
  });
});

describe("checkPhotoAnalysis", () => {
  it("removes a brand guessed from appearance, from the facts and from every text, and asks", () => {
    const d = checkPhotoAnalysis(answer(), {});
    expect(d.facts.brand).toEqual({ value: null, evidence: "appearance", known: false });
    for (const text of [d.baseTitleJa, d.baseDescriptionJa, d.ebayTitleEn, d.ebayDescriptionEn]) expect(text).not.toMatch(/tiffany/i);
    expect(d.ebayTitleEn).toBe("Silver Chain Bracelet");
    const fields = d.questions.map((q) => q.field);
    expect(fields).toEqual(expect.arrayContaining(["brand", "size", "material", "condition"]));
    expect(fields).not.toContain("authenticity");
    expect(d.corrections.join(" ")).toMatch(/brand/);
  });

  it("keeps a brand read from a label, and then asks how the seller knows it is genuine", () => {
    const d = checkPhotoAnalysis(answer({ facts: { ...answer().facts, brand: fact("Tiffany", "label") } }), {});
    expect(d.facts.brand.known).toBe(true);
    expect(d.ebayTitleEn).toContain("Tiffany");
    expect(d.questions.map((q) => q.field)).toContain("authenticity");
  });

  it('does not accept "seller" evidence when the seller wrote nothing', () => {
    const raw = answer({ facts: { ...answer().facts, size: fact("16cm", "seller") } });
    expect(checkPhotoAnalysis(raw, {}).facts.size.known).toBe(false);
    expect(checkPhotoAnalysis(raw, { sellerNotes: "内周16cm" }).facts.size).toEqual({ value: "16cm", evidence: "seller", known: true });
  });

  it('clears "new" that only the model judged, and always asks about unseen flaws', () => {
    const d = checkPhotoAnalysis(answer({ facts: { ...answer().facts, condition: { grade: "new", evidence: "appearance", visibleFlaws: [] } } }), {});
    expect(d.condition.grade).toBeNull();
    expect(d.questions.map((q) => q.field)).toContain("condition");
  });

  it("keeps the model's own question wording and shortens an over-long eBay title at a word break", () => {
    const d = checkPhotoAnalysis(
      answer({
        facts: { ...answer().facts, brand: fact(null, "none") },
        ebayTitleEn: "Silver Chain Bracelet Vintage Handmade Japan Sterling Look Women Men Gift Jewelry Accessory Rare",
        questionsJa: [{ field: "size", question: "腕周りの長さを教えてください。" }],
      }),
      {},
    );
    expect(d.ebayTitleEn.length).toBeLessThanOrEqual(80);
    expect(d.ebayTitleEn.endsWith(" ")).toBe(false);
    expect(d.questions.find((q) => q.field === "size")!.question).toBe("腕周りの長さを教えてください。");
  });

  it("rejects an answer in the wrong shape", () => {
    expect(() => checkPhotoAnalysis({ titleEn: "x" }, {})).toThrow(PhotoAnalysisValidationError);
  });
});

describe("questions fit the kind of item", () => {
  const game = () =>
    answer({
      kind: "media",
      facts: {
        itemType: fact("ゲームソフト", "label"),
        brand: fact("CAPCOM", "label"),
        model: fact("PLJM 17200", "label"),
        color: fact(null, "none"),
        material: fact(null, "none"),
        size: fact(null, "none"),
        condition: { grade: "used_good", evidence: "appearance", visibleFlaws: [] },
      },
      baseTitleJa: "PS4 ストリートファイター6",
      baseDescriptionJa: "CAPCOM の PS4 用ソフトです。",
      ebayTitleEn: "Street Fighter 6 PS4 Capcom",
      ebayDescriptionEn: "PS4 game by Capcom.",
      // What 3.1 Flash Lite asked about the real game photos on 2026-12-19.
      questionsJa: [
        { field: "material", question: "素材を教えてください。" },
        { field: "size", question: "サイズを教えてください。" },
        { field: "function", question: "動作確認はしましたか？" },
        { field: "condition", question: "ディスクの読み込み動作に問題はありませんか？" },
      ],
    });

  it("never asks a game its material, size or proof of authenticity", () => {
    const d = checkPhotoAnalysis(game(), {});
    expect(d.kind).toBe("media");
    expect(d.questions.map((q) => q.field)).toEqual(["function", "condition"]);
    // The kind's own condition question replaces the model's narrower one.
    expect(d.questions.find((q) => q.field === "condition")!.question).toMatch(/ケース・説明書/);
    expect(d.corrections.join(" ")).toMatch(/material dropped/);
  });

  it("asks a game its edition only when the model number could not be read", () => {
    const g = game();
    g.facts.model = fact(null, "none");
    expect(checkPhotoAnalysis(g, {}).questions.find((q) => q.field === "model")!.question).toMatch(/限定版/);
  });

  it("still removes a brand guessed from appearance on a game, without asking it", () => {
    const g = game();
    g.facts.brand = fact("Nintendo", "appearance");
    g.ebayTitleEn = "Nintendo Street Fighter 6 PS4";
    const d = checkPhotoAnalysis(g, {});
    expect(d.facts.brand.value).toBeNull();
    expect(d.ebayTitleEn).toBe("Street Fighter 6 PS4");
    expect(d.questions.map((q) => q.field)).not.toContain("brand");
  });

  it("asks clothing its size tag and measurements, and proof for a known brand", () => {
    const d = checkPhotoAnalysis(answer({ kind: "clothing", facts: { ...answer().facts, brand: fact("UNIQLO", "label") } }), {});
    const byField = Object.fromEntries(d.questions.map((q) => [q.field, q.question]));
    expect(byField.size).toMatch(/着丈/);
    expect(byField.material).toMatch(/タグ/);
    expect(byField.authenticity).toBeDefined();
  });

  it("asks a dish its measurements and chips, not its brand or material", () => {
    const d = checkPhotoAnalysis(answer({ kind: "tableware" }), {});
    const byField = Object.fromEntries(d.questions.map((q) => [q.field, q.question]));
    expect(Object.keys(byField).sort()).toEqual(["condition", "size"]);
    expect(byField.size).toMatch(/直径/);
    expect(byField.condition).toMatch(/欠け/);
  });

  it("treats an unknown kind as other and asks everything", () => {
    const d = checkPhotoAnalysis(answer({ kind: "spaceship" }), {});
    expect(d.kind).toBe("other");
    expect(d.questions.map((q) => q.field)).toEqual(expect.arrayContaining(["brand", "model", "size", "material", "condition"]));
  });
});

describe("analyzeProductPhotos", () => {
  it("never calls the model when no photo could be cleaned", async () => {
    const client = { generateJson: vi.fn() };
    await expect(analyzeProductPhotos(client, { photos: [new Uint8Array([0])] })).rejects.toThrow(/No photo/);
    expect(client.generateJson).not.toHaveBeenCalled();
  });

  it("analyzes a BASE product from its photo URLs alone", async () => {
    const client = { generateJson: vi.fn().mockResolvedValue(answer()) };
    const r = await analyzeProductPhotos(client, { photoUrls: ["https://base-ec2.akamaized.net/images/item/origin/a.jpg"] });
    expect(client.generateJson.mock.calls[0]![0].images).toEqual([{ mimeType: "image/jpeg", url: "https://base-ec2.akamaized.net/images/item/origin/a.jpg" }]);
    expect(r.draft.facts.brand.value).toBeNull();
  });

  it("sends the cleaned photos and returns the checked draft", async () => {
    const client = { generateJson: vi.fn().mockResolvedValue(answer()) };
    const r = await analyzeProductPhotos(client, { photos: [photo("photo-480x360.jpg")], sellerNotes: "  " });
    expect(client.generateJson.mock.calls[0]![0].images).toHaveLength(1);
    expect(r.draft.facts.brand.value).toBeNull();
  });
});

describe("a hallmark the seller stated and the photos do not show", () => {
  const raw = answer({
    kind: "jewelry",
    observationsJa: ["銀色のチェーン", "刻印は写真では確認できません"],
    baseDescriptionJa: "ブレスレットです。刻印は見当たりません。",
    ebayDescriptionEn: "A bracelet in silver tone. No hallmark visible.",
    questionsJa: [{ field: "hallmark", question: "刻印はありますか？" }],
  });

  it("is taken from the seller, never as missing, and not asked again", () => {
    const d = checkPhotoAnalysis(raw, { sellerNotes: "今の説明:\n刻印 : 925" });
    expect(d.baseDescriptionJa).toBe("ブレスレットです。\n・刻印: 925");
    expect(d.ebayDescriptionEn).toBe("A bracelet in silver tone.\nHallmark: 925");
    expect(d.observationsJa).toEqual(["銀色のチェーン"]);
    expect(d.questions.some((q) => q.question.includes("刻印"))).toBe(false);
    expect(d.corrections.some((c) => c.startsWith("hallmark:"))).toBe(true);
  });

  it("is still asked about when the seller wrote nothing", () => {
    const d = checkPhotoAnalysis(raw, { sellerNotes: null });
    expect(d.questions.some((q) => q.question.includes("刻印"))).toBe(true);
    expect(d.observationsJa).toHaveLength(2);
  });
});
