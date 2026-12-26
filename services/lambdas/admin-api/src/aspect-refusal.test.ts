import { describe, expect, it } from "vitest";
import { refusedAspectsJa } from "./aspect-refusal.js";

describe("refusedAspectsJa", () => {
  const specs = [
    { name: "Main Stone", required: true, selectionOnly: true, multi: false, values: ["No Stone", "Onyx", ...Array.from({ length: 20 }, (_, i) => `Stone ${i}`)] },
    { name: "Color", required: false, selectionOnly: false, multi: false, values: ["Black"] },
  ];
  it("names eBay's choices for a fixed list", () => {
    const text = refusedAspectsJa([{ name: "main stone", before: null, after: "オニキス" }, { name: "Color", before: null, after: "x" }], specs);
    expect(text).toContain("No Stone、Onyx");
    expect(text).toContain("など");
    expect(text).not.toContain("Color");
  });
  it("falls back to the length limit", () => {
    expect(refusedAspectsJa([{ name: "Brand", before: null, after: "x".repeat(99) }], null)).toContain("「Brand」");
  });
});
