import { describe, expect, it } from "vitest";
import { isTranslationOnly, rulesCompleteOnceTranslated, translationPhrases, translationPrompt, validateTranslations } from "./ai-translation.js";
import { BUILTIN_GLOSSARY } from "./listing-glossary.js";
import { analyzeProduct } from "./rule-listing.js";

describe("V16 translation-only path", () => {
  it("applies only when translation is the sole gap", () => {
    expect(isTranslationOnly(["untranslated_title"])).toBe(true);
    expect(isTranslationOnly(["untranslated_title", "untranslated_brand"])).toBe(true);
    expect(isTranslationOnly(["untranslated_title", "condition_not_stated"])).toBe(false);
    expect(isTranslationOnly([])).toBe(false);
  });

  it("sends only distinct short phrases, and refuses an oversized request", () => {
    expect(translationPhrases(["南部鉄器", "南部鉄器", " 急須 "])).toEqual(["南部鉄器", "急須"]);
    expect(translationPhrases([])).toBeNull();
    expect(translationPhrases(Array.from({ length: 13 }, (_, i) => `語${i}`))).toBeNull();
    expect(translationPhrases(["あ".repeat(31)])).toBeNull();
    const p = translationPrompt(["南部鉄器"]);
    expect(p.user).toBe('{"phrases":["南部鉄器"]}');
    expect(p.system.length).toBeLessThan(600);
  });

  it("accepts plain short English for every phrase and rejects anything else", () => {
    expect(validateTranslations(["南部鉄器", "急須"], { translations: { 南部鉄器: "Nambu Tekki Cast Iron", 急須: "Teapot" } })).toEqual({
      ok: true,
      translations: { 南部鉄器: "Nambu Tekki Cast Iron", 急須: "Teapot" },
    });
    expect(validateTranslations(["急須"], { translations: {} }).ok).toBe(false);
    expect(validateTranslations(["急須"], { translations: { 急須: "急須" } }).ok).toBe(false);
    expect(validateTranslations(["急須"], { translations: { 急須: "Brand New Teapot" } }).ok).toBe(false);
    expect(validateTranslations(["急須"], { translations: { 急須: "Authentic Teapot" } }).ok).toBe(false);
    expect(validateTranslations(["急須"], { translations: { 急須: "x".repeat(41) } }).ok).toBe(false);
    expect(validateTranslations(["急須"], null).ok).toBe(false);
  });

  it("validated phrases extend the glossary so the rule engine finishes the title itself", () => {
    const source = { titleJa: "南部鉄器 急須", descriptionJa: "未使用品です。", brand: null, material: null, sizeLabel: null, priceJpy: 9800, imageCount: 3 };
    const before = analyzeProduct(source);
    expect(before.gaps).toContain("untranslated_title");
    const check = validateTranslations(before.untranslatedTitle, { translations: Object.fromEntries(before.untranslatedTitle.map((p) => [p, p === "急須" ? "Teapot" : "Nambu Cast Iron"])) });
    if (!check.ok) throw new Error(check.reason);
    const after = analyzeProduct(source, { ...BUILTIN_GLOSSARY, ...check.translations });
    expect(after.gaps).not.toContain("untranslated_title");
    expect(after.titleEn).toMatch(/Teapot/);
  });

  it("pays for a translation only when the known words already complete the rules", () => {
    const base = { descriptionJa: "未使用品です。", brand: null, material: null, sizeLabel: null, priceJpy: 9800, imageCount: 3 };
    // The category comes from the known words ("Teapot"): translating 南部鉄器 finishes it.
    expect(rulesCompleteOnceTranslated({ ...base, titleJa: "南部鉄器 急須" }, ["南部鉄器"])).toBe(true);
    // Trading cards have no category rule: the translation alone could never finish it.
    expect(rulesCompleteOnceTranslated({ ...base, titleJa: "ポケモンカード 25枚セット" }, ["ポケモンカード"])).toBe(false);
  });
});
