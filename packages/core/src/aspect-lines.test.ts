import { describe, expect, it } from "vitest";
import { aspectCorrections, oldValuesInText, withCorrectedAspectLines } from "./aspect-lines.js";

const HTML = "<h2>Beaded Bracelet</h2><ul><li>Condition: Used</li><li>Brand: Adorable Charms</li><li>Color: Black</li></ul><p>Please check all photos.</p>";

describe("an item specific corrected after the English was written", () => {
  it("finds what changed; blank and missing are the same", () => {
    expect(aspectCorrections({ Brand: "A", Type: "Cuff", Size: null }, { Brand: " B ", Type: "Cuff ", Size: "", Color: "Red" })).toEqual([
      { name: "Brand", before: "A", after: "B" },
      { name: "Color", before: null, after: "Red" },
    ]);
    expect(aspectCorrections({ Brand: "A" }, { Brand: "" })).toEqual([{ name: "Brand", before: "A", after: null }]);
  });

  it("changes the line that states the old value, and only that line", () => {
    const fix = [{ name: "Brand", before: "Adorable Charms", after: "Unbranded" }];
    expect(withCorrectedAspectLines(HTML, fix)).toBe(HTML.replace("Adorable Charms", "Unbranded"));
    expect(withCorrectedAspectLines("<ul><li><strong>Brand:</strong> Adorable Charms</li></ul>", fix)).toBe("<ul><li><strong>Brand:</strong> Unbranded</li></ul>");
    expect(withCorrectedAspectLines("<li>Brand: Adorable Charms and more</li>", fix)).toBe("<li>Brand: Adorable Charms and more</li>");
    expect(withCorrectedAspectLines(HTML, [{ name: "Color", before: "Red", after: "Blue" }])).toBe(HTML);
  });

  it("drops the line when the value was emptied, and escapes what is written", () => {
    expect(withCorrectedAspectLines(HTML, [{ name: "Brand", before: "Adorable Charms", after: null }])).toBe(HTML.replace("<li>Brand: Adorable Charms</li>", ""));
    expect(withCorrectedAspectLines("<li>Brand: A &amp; B (x)</li>", [{ name: "Brand", before: "A & B (x)", after: "$& <b>" }])).toBe("<li>Brand: $&amp; &lt;b&gt;</li>");
  });

  it("names old values the rest of the English still has", () => {
    const stone = [{ name: "Main Stone", before: "Black Opal", after: "No Stone" }];
    expect(oldValuesInText("Black Opal Bracelet", "", stone)).toEqual(["Black Opal"]);
    expect(oldValuesInText("Bracelet", "<p>Set with a <b>black opal</b>.</p>", stone)).toEqual(["Black Opal"]);
    expect(oldValuesInText("Bracelet", "<p>Black Opalite</p>", stone)).toEqual([]);
    expect(oldValuesInText("Rose Gold Ring", "", [{ name: "Metal", before: "Gold", after: "Rose Gold" }])).toEqual([]);
    expect(oldValuesInText("No Stone", "", [{ name: "Main Stone", before: "No Stone", after: "Onyx" }])).toEqual([]);
  });
});
