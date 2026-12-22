import { beforeEach, describe, expect, it, vi } from "vitest";

const cache = new Map<string, unknown>();
vi.mock("@ai-ec/db", () => ({
  readTaxonomyCache: async (_db: unknown, key: string) => cache.get(key),
  writeTaxonomyCache: async (_db: unknown, key: string, value: unknown) => void cache.set(key, value),
  learnedCategories: async () => new Map(),
  aspectSpecsCacheKey: (id: string) => `aspectspec:v1:${id}`,
}));
vi.mock("./ebay.js", () => ({ createEbayAdapter: vi.fn() }));
vi.mock("./secrets.js", () => ({ getAppCredentials: vi.fn() }));

const { checkEbayReadiness, saveWordTranslations, translationKey } = await import("./ebay-readiness.js");
const { newRuleRunStats } = await import("./rule-draft.js");

/** Like the first real listing: a used silver bracelet, condition line added by the listing screen. */
const listing = {
  titleJa: "シルバー925 ブレスレット",
  descriptionJa: "細かい傷があります。\n\n【商品の状態】やや傷や汚れあり",
  brand: null,
  material: null,
  sizeLabel: null,
  priceJpy: 56000,
  imageCount: 3,
};

function taxonomy(extraRequired: Array<{ name: string; selectionOnly: boolean; values: string[] }> = []) {
  return {
    suggest: vi.fn(async () => [{ ebayCategoryId: "900", label: "Bracelets", path: "Jewelry & Watches > Fashion Jewelry" }]),
    aspectSpecs: vi.fn(async () => [
      { name: "Brand", required: true, selectionOnly: false, multi: false, values: [] },
      { name: "Metal", required: true, selectionOnly: false, multi: false, values: ["Sterling Silver", "Silver"] },
      ...extraRequired.map((a) => ({ ...a, required: true, multi: false })),
    ]),
  };
}

const deps = (t: ReturnType<typeof taxonomy>) => ({ taxonomy: t, learned: async () => new Map(), stats: newRuleRunStats() });

describe("出品時点で eBay に必要な情報", () => {
  beforeEach(() => cache.clear());

  it("passes a listing the eBay draft step can finish by itself", async () => {
    const r = await checkEbayReadiness({} as never, "t1", listing, deps(taxonomy()));
    expect(r).toEqual({ ok: true, fixes: [], words: [], aspects: [], categoryId: null });
  });

  it("asks for eBay's required item specifics, with eBay's own choices", async () => {
    const t = taxonomy([{ name: "Closure", selectionOnly: true, values: ["Hook", "Magnetic"] }]);
    const r = await checkEbayReadiness({} as never, "t1", listing, deps(t));
    expect(r.ok).toBe(false);
    expect(r.aspects).toEqual([{ name: "Closure", selectionOnly: true, values: ["Hook", "Magnetic"] }]);
    expect(r.categoryId).toBe("900");

    // Answered: the same check passes, as the eBay draft step would.
    const answered = await checkEbayReadiness({} as never, "t1", { ...listing, merchantAspects: { Closure: "Hook" } }, deps(t));
    expect(answered.ok).toBe(true);
  });

  it("asks for English of an unknown title word, and its item specifics in the same round", async () => {
    const t = taxonomy([{ name: "Closure", selectionOnly: true, values: ["Hook", "Magnetic"] }]);
    const titled = { ...listing, titleJa: "南部鉄器 シルバー925 ブレスレット" };
    const r = await checkEbayReadiness({} as never, "t1", titled, deps(t));
    expect(r.ok).toBe(false);
    expect(r.words).toEqual(["南部鉄器"]);
    expect(r.aspects.map((a) => a.name)).toEqual(["Closure"]);
    expect(r.fixes).toEqual([]);

    // The seller's English is kept for the shop and used from then on (no AI, no asking again).
    expect(await saveWordTranslations({} as never, "t1", r.words, { 南部鉄器: "Nambu Ironware" })).toEqual({ ok: true, saved: ["南部鉄器"] });
    expect(cache.get(translationKey("t1", "南部鉄器"))).toBe("Nambu Ironware");
    const again = await checkEbayReadiness({} as never, "t1", { ...titled, merchantAspects: { Closure: "Hook" } }, deps(t));
    expect(again.ok).toBe(true);
  });

  it("refuses English that is not plain, or that claims a condition", async () => {
    expect((await saveWordTranslations({} as never, "t1", ["南部鉄器"], { 南部鉄器: "テツ" })).ok).toBe(false);
    expect((await saveWordTranslations({} as never, "t1", ["南部鉄器"], { 南部鉄器: "New Iron" })).ok).toBe(false);
    // Words it did not ask about are ignored, not stored.
    expect(await saveWordTranslations({} as never, "t1", ["南部鉄器"], { 何か: "Something" })).toEqual({ ok: true, saved: [] });
    expect(cache.size).toBe(0);
  });

  it("says what to fix in the form when the text itself is the problem", async () => {
    const t = taxonomy();
    const mixed = await checkEbayReadiness({} as never, "t1", { ...listing, descriptionJa: "使用感があります。\n\n【商品の状態】新品・未開封" }, deps(t));
    expect(mixed.ok).toBe(false);
    expect(mixed.fixes).toHaveLength(1);
    expect(mixed.fixes[0]).toContain("食い違っています");
    expect(mixed.fixes[0]).toContain("使用感");

    const noKind = await checkEbayReadiness({} as never, "t1", { ...listing, titleJa: "シルバー925" }, deps(t));
    expect(noKind.fixes.join("")).toContain("何の商品かが分かる言葉");
    expect(t.suggest).not.toHaveBeenCalled();
  });
});
