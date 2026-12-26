import type { ItemAspectSpec } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { checkPhotoAspects, photoAspectsPrompt, readAspectsFromPhotos } from "./photo-aspects.js";

const spec = (name: string, values: string[]): ItemAspectSpec => ({ name, required: true, selectionOnly: false, multi: false, values });
const STYLE = spec("Style", ["Beaded", "Chain", "Unknown"]);
const STONE = spec("Main Stone", ["Black Opal", "Onyx", "No Stone", "Unknown"]);
const METAL = spec("Metal", ["Silver", "Sterling Silver", "Unknown"]);
const PURITY = spec("Metal Purity", ["925", "950", "Unknown"]);
const ALL = [STYLE, STONE, METAL, PURITY];
const say = (name: string, value: string | null, basis: string, readText: string | null = null) => ({ name, value, basis, readText });

describe("item specifics read from photos", () => {
  it("takes what is visible, and what a mark on the item says", () => {
    const raw = { sameItem: true, aspects: [say("style", "beaded", "visible"), say("Metal", "Sterling Silver", "text", "925"), say("Metal Purity", "925", "text", "stamped 925")] };
    expect(checkPhotoAspects(raw, ALL)).toEqual({ Style: "Beaded", "Main Stone": null, Metal: "Sterling Silver", "Metal Purity": "925" });
  });

  it("never takes a stone or a metal from its look, whatever the model claims", () => {
    const raw = { sameItem: true, aspects: [say("Main Stone", "Black Opal", "visible"), say("Metal", "Silver", "text", ""), say("Metal Purity", "950", "text", "925")] };
    expect(checkPhotoAspects(raw, [STONE, METAL, PURITY])).toEqual({ "Main Stone": null, Metal: null, "Metal Purity": null });
  });

  it("may see that there is no stone", () => {
    expect(checkPhotoAspects({ sameItem: true, aspects: [say("Main Stone", "No Stone", "visible")] }, [STONE])).toEqual({ "Main Stone": "No Stone" });
  });

  it("uses nothing when unsure, off eBay's list, or when the photos show another item", () => {
    const off = [say("Style", "Bohemian", "visible"), say("Main Stone", "Onyx", "unsure"), say("Metal", "Unknown", "visible")];
    expect(checkPhotoAspects({ sameItem: true, aspects: off }, [STYLE, STONE, METAL])).toEqual({ Style: null, "Main Stone": null, Metal: null });
    expect(checkPhotoAspects({ sameItem: false, aspects: [say("Style", "Beaded", "visible")] }, [STYLE])).toEqual({ Style: null });
    expect(() => checkPhotoAspects({ hello: 1 }, [STYLE])).toThrow();
  });

  it("sends only public product photos, with the seller's words and eBay's values", async () => {
    const input = { photoUrls: ["https://base-ec2.akamaized.net/images/item/origin/a.jpg", "https://evil.example/x.jpg"], sellerNotes: "刻印: 925" };
    const p = photoAspectsPrompt(input, [STYLE]);
    expect(p.images).toHaveLength(1);
    expect(p.user).toContain("刻印: 925");
    expect(p.user).toContain('"Beaded"');
    let calls = 0;
    const client = { generateJson: async () => (calls++, { sameItem: true, aspects: [] }) };
    await expect(readAspectsFromPhotos(client, { photoUrls: ["https://evil.example/x.jpg"] }, [STYLE])).rejects.toThrow();
    expect(calls).toBe(0);
  });
});
