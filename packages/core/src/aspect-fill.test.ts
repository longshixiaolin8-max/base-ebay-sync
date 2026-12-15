import { describe, expect, it } from "vitest";
import { fillAspectsFromText, type ItemAspectSpec, mergeMerchantAspects, validateMerchantAspects } from "./aspect-fill.js";

const spec = (name: string, values: string[], o: Partial<ItemAspectSpec> = {}): ItemAspectSpec => ({
  name,
  required: true,
  selectionOnly: false,
  multi: false,
  values,
  ...o,
});

describe("required aspects from the merchant's own words", () => {
  const SPECS = [
    spec("Type", ["Bangle", "Beaded", "Chain", "Charm", "Cuff"], { selectionOnly: true }),
    spec("Main Stone", ["Amethyst", "Pearl", "Rose Quartz", "Quartz", "No Stone", "Other"]),
    spec("Style", ["Beaded", "Boho", "Statement"]),
    spec("Metal", ["Silver", "Sterling Silver", "Gold"]),
    spec("Color", ["Red", "Blue"], { required: false }),
  ];

  it("fills a required aspect only when the text names one of eBay's values", () => {
    const filled = fillAspectsFromText(SPECS, { Brand: "Unbranded" }, ["Ball Beads Bracelet Rose Quartz Sterling Silver Red"]);
    expect(filled).toEqual({ Type: "Beaded", Style: "Beaded", "Main Stone": "Rose Quartz", Metal: "Sterling Silver" });
  });

  it("leaves it empty when nothing is named, when the named values conflict, or for placeholders", () => {
    expect(fillAspectsFromText(SPECS, {}, ["Bracelet"])).toEqual({});
    expect(fillAspectsFromText(SPECS, {}, ["Amethyst and Pearl bracelet"])).not.toHaveProperty("Main Stone");
    expect(fillAspectsFromText(SPECS, {}, ["Other bracelet"])).not.toHaveProperty("Main Stone");
  });

  it("never overrides a value already known, and ignores optional aspects", () => {
    expect(fillAspectsFromText(SPECS, { Metal: "Gold" }, ["Silver bracelet"])).not.toHaveProperty("Metal");
    expect(fillAspectsFromText(SPECS, {}, ["Blue bracelet"])).not.toHaveProperty("Color");
  });

  it("merchant values win and empty ones are ignored", () => {
    expect(mergeMerchantAspects({ Type: "Chain", Brand: "Unbranded" }, { Type: "Cuff", Style: " " })).toEqual({ Type: "Cuff", Brand: "Unbranded" });
  });

  it("validates merchant input against eBay's list for selection-only aspects", () => {
    expect(validateMerchantAspects({ type: "beaded", "Main Stone": "Moonstone", Style: "" }, SPECS)).toEqual({
      ok: true,
      aspects: { Type: "Beaded", "Main Stone": "Moonstone", Style: "" },
    });
    expect(validateMerchantAspects({ Type: "Rope" }, SPECS)).toMatchObject({ ok: false });
    expect(validateMerchantAspects({ Type: "x".repeat(66) }, null)).toMatchObject({ ok: false });
    expect(validateMerchantAspects(["Type"], null)).toMatchObject({ ok: false });
    expect(validateMerchantAspects({ Type: 3 }, null)).toMatchObject({ ok: false });
  });
});
