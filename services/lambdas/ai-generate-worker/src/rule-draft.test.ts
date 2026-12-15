import { beforeEach, describe, expect, it, vi } from "vitest";

const cache = new Map<string, unknown>();
vi.mock("@ai-ec/db", () => ({
  readTaxonomyCache: async (_db: unknown, key: string) => cache.get(key),
  writeTaxonomyCache: async (_db: unknown, key: string, value: unknown) => void cache.set(key, value),
  learnedCategories: async () => new Map(),
}));
vi.mock("@ai-ec/lambda-shared", () => ({
  createEbayAdapter: vi.fn(),
  getAppCredentials: vi.fn(),
}));

const { buildRuleDraft, newRuleRunStats } = await import("./rule-draft.js");

const bracelet = {
  titleJa: "シルバー925 ボールビーズブレスレット",
  descriptionJa: "ヴィンテージ品のため、小傷や経年による風合いがございます。\nカラー : silver",
  brand: null,
  material: null,
  sizeLabel: null,
  priceJpy: 56000,
  imageCount: 6,
};

function taxonomy() {
  return {
    suggest: vi.fn(async () => [
      { ebayCategoryId: "900", label: "Charms & Charm Bracelets", path: "Jewelry & Watches > Fashion Jewelry" },
      { ebayCategoryId: "901", label: "Bracelets", path: "Jewelry & Watches > Fine Jewelry" },
    ]),
    requiredAspects: vi.fn(async () => ["Brand", "Metal"]),
  };
}

const noLearned = async () => new Map<string, { ebayCategoryId: string; label: string }>();

describe("buildRuleDraft", () => {
  beforeEach(() => cache.clear());

  it("takes eBay's first suggestion of the right type, then serves repeats from the shared cache", async () => {
    const t = taxonomy();
    const stats = newRuleRunStats();
    const first = await buildRuleDraft({} as never, "tenant-a", bracelet, { taxonomy: t, learned: noLearned, stats });
    expect(first).toMatchObject({ ok: true, listing: { categoryCandidates: [{ ebayCategoryId: "900" }], itemSpecifics: { Metal: "Sterling Silver", Brand: "Unbranded" } } });
    expect(t.suggest).toHaveBeenCalledWith("sterling silver bracelet");

    const second = await buildRuleDraft({} as never, "tenant-b", { ...bracelet, titleJa: "シルバー925 ブレスレット" }, { taxonomy: t, learned: noLearned, stats });
    expect(second.ok).toBe(true);
    expect(t.suggest).toHaveBeenCalledTimes(1);
    expect(t.requiredAspects).toHaveBeenCalledTimes(1);
    expect(stats).toEqual({ taxonomyCalls: 2, taxonomyCacheHits: 2, learnedHits: 0 });
  });

  it("prefers the category the merchant already published this item type under", async () => {
    const t = taxonomy();
    const stats = newRuleRunStats();
    const learned = async () => new Map([["bracelet|", { ebayCategoryId: "777", label: "Bracelets" }]]);
    const r = await buildRuleDraft({} as never, "tenant-a", bracelet, { taxonomy: t, learned, stats });
    expect(r).toMatchObject({ ok: true, listing: { categoryCandidates: [{ ebayCategoryId: "777" }] } });
    expect(t.suggest).not.toHaveBeenCalled();
    expect(stats.learnedHits).toBe(1);
  });

  it("refuses an eBay suggestion that is not the item type", async () => {
    const t = { ...taxonomy(), suggest: vi.fn(async () => [{ ebayCategoryId: "5", label: "Beads", path: "Crafts > Beading" }]) };
    const r = await buildRuleDraft({} as never, "tenant-a", bracelet, { taxonomy: t, learned: noLearned, stats: newRuleRunStats() });
    expect(r).toMatchObject({ ok: false, gaps: ["category_unverified"] });
  });

  it("does not ask eBay at all when the product is already blocked", async () => {
    const t = taxonomy();
    const r = await buildRuleDraft({} as never, "tenant-a", { ...bracelet, descriptionJa: "" }, { taxonomy: t, learned: noLearned, stats: newRuleRunStats() });
    expect(r).toMatchObject({ ok: false, gaps: ["condition_not_stated"] });
    expect(t.suggest).not.toHaveBeenCalled();
  });

  it("lets an eBay outage propagate so the job is retried", async () => {
    const t = { ...taxonomy(), suggest: vi.fn(async () => Promise.reject(new Error("503"))) };
    await expect(buildRuleDraft({} as never, "tenant-a", bracelet, { taxonomy: t, learned: noLearned, stats: newRuleRunStats() })).rejects.toThrow("503");
  });
});
