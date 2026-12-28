import { describe, expect, it } from "vitest";
import { NOTHING_KEPT, stockShown, typedText, withKept, type EditText } from "./kept-edit";

const saved: EditText = { titleJa: "見本の腕輪", descriptionJa: "見本です。", price: "20000", titleEn: "Sample Bracelet", descriptionEn: "<p>A sample.</p>" };

describe("what is typed on the product page and not saved", () => {
  it("keeps a description being written when the product is read again, and takes what changed elsewhere", () => {
    const text = typedText({ ...saved, descriptionJa: "書きかけ" }, saved);
    expect(text).toEqual({ descriptionJa: "書きかけ" });
    // BASE's price moved meanwhile: the new one is shown, the typed text stays.
    expect(withKept({ ...saved, price: "21000" }, { text, stock: null })).toEqual({ ...saved, price: "21000", descriptionJa: "書きかけ" });
  });

  it("keeps a field emptied on purpose, and nothing when only a space was added to a title", () => {
    expect(typedText({ ...saved, descriptionJa: "" }, saved)).toEqual({ descriptionJa: "" });
    expect(typedText({ ...saved, titleJa: "見本の腕輪 " }, saved)).toEqual({});
    expect(withKept(saved, NOTHING_KEPT)).toEqual(saved);
  });

  it("drops a typed stock figure once the stock has moved", () => {
    const kept = { text: {}, stock: { seen: 3, typed: "5" } };
    expect(stockShown(3, kept)).toBe("5");
    expect(stockShown(2, kept)).toBe("2");
    expect(stockShown(null, kept)).toBe("");
  });
});
