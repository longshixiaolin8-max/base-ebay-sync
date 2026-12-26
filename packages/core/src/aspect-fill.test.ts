import { describe, expect, it } from "vitest";
import { estimateAspects, estimateAspectsFromText, fillAspectsFromText, type ItemAspectSpec, mergeMerchantAspects, validateMerchantAspects } from "./aspect-fill.js";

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

describe("estimated aspects (merchant opted in)", () => {
  const SPECS = [
    spec("Type", ["Bangle", "Beaded", "Chain", "Charm", "Cuff"], { selectionOnly: true }),
    spec("Main Stone", ["Amethyst", "Onyx", "Turquoise", "No Stone", "Other"]),
    spec("Style", ["Ball Chain", "Boho", "Statement"]),
    spec("Theme", ["Animals", "Cross", "Love"], { selectionOnly: true }),
    spec("Setting Style", []),
    spec("Era", ["Art Deco", "Victorian"], { selectionOnly: true }),
    spec("Brand", []),
  ];
  const texts = (primary: string, secondary = "") => ({ primary: [primary], secondary: [secondary] });

  it("uses the list's 'none' value when the BASE text names nothing", () => {
    expect(estimateAspectsFromText(SPECS, {}, texts("Ball Bead Bracelet"))["Main Stone"]).toBe("No Stone");
  });

  it("prefers what the title names over the description", () => {
    const e = estimateAspectsFromText(SPECS, {}, texts("Ball Bead Bracelet", "Silver beads with a black accent and a cross charm. Onyx"));
    expect(e["Main Stone"]).toBe("Onyx");
    expect(e.Theme).toBe("Cross"); // named in the description only
    expect(estimateAspectsFromText(SPECS, {}, texts("Charm Bracelet", "bangle")).Type).toBe("Charm");
  });

  it("leaves an aspect to the seller when the text shares only a word with eBay's values", () => {
    const specs = [spec("Main Stone", ["Black Opal", "Onyx", "No Stone"]), spec("Style", ["Ball Chain", "Boho"]), spec("Brand", ["Adorable Charms", "Onyx"])];
    const e = estimateAspectsFromText(specs, {}, texts("Ball Bead Bracelet", "Silver beads with a black accent and a cross charm"));
    expect(e).toEqual({});
    expect(estimateAspectsFromText(specs, {}, texts("Onyx Bracelet"))).toEqual({ "Main Stone": "Onyx", Style: "Does Not Apply" });
  });

  it("says Unknown, where eBay offers it, rather than picking something close", () => {
    const specs = [spec("Main Stone", ["Black Opal", "No Stone", "Unknown"]), spec("Metal", ["Silver", "Unknown"])];
    expect(estimateAspectsFromText(specs, {}, texts("Ball Bead Bracelet", "a black accent"))).toEqual({ "Main Stone": "Unknown", Metal: "Unknown" });
    expect(estimateAspectsFromText(specs, {}, texts("Silver Bracelet"))).toEqual({ "Main Stone": "No Stone", Metal: "Silver" });
  });

  it("uses a photo reading only where BASE does not say, and Unknown where the photo cannot tell", () => {
    const specs = [spec("Main Stone", ["Onyx", "No Stone", "Unknown"]), spec("Style", ["Beaded", "Chain"]), spec("Metal", ["Silver", "Gold"])];
    const r = estimateAspects(specs, {}, texts("Silver Bracelet"), { "Main Stone": null, Style: "Beaded", Metal: "Gold" });
    expect(r.estimated).toEqual({ "Main Stone": "Unknown", Metal: "Silver" });
    expect(r.fromPhotos).toEqual({ Style: "Beaded" });
    expect(r.open.map((s) => s.name)).toEqual(["Main Stone", "Style"]);
  });

  it("fills free-text aspects with Does Not Apply, but leaves selection-only ones with no match and Brand alone", () => {
    const e = estimateAspectsFromText(SPECS, {}, texts("Bracelet"));
    expect(e["Setting Style"]).toBe("Does Not Apply");
    expect(e).not.toHaveProperty("Era");
    expect(e).not.toHaveProperty("Brand");
  });

  it("never replaces a known value", () => {
    expect(estimateAspectsFromText(SPECS, { "Main Stone": "Amethyst" }, texts("Onyx Bracelet"))).not.toHaveProperty("Main Stone");
  });
});
