import { describe, expect, it } from "vitest";
import { detailChanges, refusalParts } from "./live-details";

describe("what a change of a live listing's details says before it is sent", () => {
  it("names each change, in the seller's words", () => {
    expect(detailChanges({ Material: "Silver", Brand: null }, { Material: "Gold", Brand: "Sample" }, "USED_GOOD", "NEW")).toEqual([
      { label: "素材", before: "Silver", after: "Gold" },
      { label: "ブランド", before: "空欄", after: "Sample" },
      { label: "商品の状態", before: expect.any(String), after: "新品（未開封・タグ付き）" },
    ]);
    expect(detailChanges({ Material: "Silver" }, { Material: "" }, "NEW", "NEW")).toEqual([{ label: "素材", before: "Silver", after: "空欄" }]);
  });

  it("is empty when nothing would change", () => {
    expect(detailChanges({ Material: "Silver", Brand: null }, { Material: " Silver ", Brand: "  " }, "NEW", "NEW")).toEqual([]);
  });

  it("reads what to fill in and what to choose from out of a refusal", () => {
    expect(refusalParts('{"error":"x","missing":["Type"]}')).toEqual({ missing: ["Type"], allowed: [] });
    expect(refusalParts('{"allowed":["NEW",3]}')).toEqual({ missing: [], allowed: ["NEW"] });
    for (const m of ["", "null", "<html>", '{"missing":"Type"}']) expect(refusalParts(m), m).toEqual({ missing: [], allowed: [] });
  });
});
