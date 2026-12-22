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
    aspectSpecs: vi.fn(async () => [
      { name: "Brand", required: true, selectionOnly: false, multi: false, values: [] },
      { name: "Metal", required: true, selectionOnly: false, multi: false, values: ["Sterling Silver", "Silver"] },
      { name: "Color", required: false, selectionOnly: false, multi: false, values: ["Red", "Blue"] },
    ]),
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
    expect(t.aspectSpecs).toHaveBeenCalledTimes(1);
    expect(stats).toEqual({ taxonomyCalls: 2, taxonomyCacheHits: 2, learnedHits: 0 });
    // Only the required aspects are cached (a full jewelry list is too large a row).
    expect((cache.get("aspectspec:v1:900") as Array<{ name: string }>).map((a) => a.name)).toEqual(["Brand", "Metal"]);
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

  describe("required item specifics (eBay's values, the merchant's words)", () => {
    const braceletSpecs = [
      { name: "Brand", required: true, selectionOnly: false, multi: false, values: [] },
      { name: "Type", required: true, selectionOnly: true, multi: false, values: ["Bangle", "Beaded", "Chain", "Cuff"] },
      { name: "Main Stone", required: true, selectionOnly: false, multi: false, values: ["Amethyst", "Pearl", "No Stone"] },
      { name: "Metal", required: false, selectionOnly: false, multi: false, values: ["Sterling Silver"] },
    ];
    const withSpecs = () => ({ ...taxonomy(), aspectSpecs: vi.fn(async () => braceletSpecs) });

    it("fills what the title names from eBay's list and holds the rest with the category", async () => {
      const r = await buildRuleDraft({} as never, "tenant-a", bracelet, { taxonomy: withSpecs(), learned: noLearned, stats: newRuleRunStats() });
      expect(r).toMatchObject({ ok: false, gaps: ["missing_required_aspects"], missingAspects: ["Main Stone"], categoryId: "900" });
      expect(r.ok ? null : r.analysis.titleEn).toContain("Bead");
    });

    it("completes once the merchant entered the missing aspect, and says where each value came from", async () => {
      const r = await buildRuleDraft(
        {} as never,
        "tenant-a",
        { ...bracelet, merchantAspects: { "Main Stone": "No Stone" } },
        { taxonomy: withSpecs(), learned: noLearned, stats: newRuleRunStats() },
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.listing.itemSpecifics).toMatchObject({ Type: "Beaded", "Main Stone": "No Stone", Brand: "Unbranded" });
      expect(r.listing.reviewNotes.join(" ")).toMatch(/entered by the seller: Main Stone/);
      expect(r.listing.reviewNotes.join(" ")).toMatch(/named in the title: Type=Beaded/);
    });
  });
});
