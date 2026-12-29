import { describe, expect, it } from "vitest";
import { changedMeanwhile, JAPANESE_KEYS, NOTHING_KEPT, stockShown, stockTyped, typedOver, typedText, withKept, withoutSaved, type EditText } from "./kept-edit";
import { typedNumber } from "../../lib/typed-number";

const saved: EditText = { titleJa: "見本の腕輪", descriptionJa: "見本です。", price: "20000", titleEn: "Sample Bracelet", descriptionEn: "<p>A sample.</p>" };

describe("what is typed on the product page and not saved", () => {
  it("keeps a description being written when the product is read again, and takes what changed elsewhere", () => {
    const text = typedText({ ...saved, descriptionJa: "書きかけ" }, saved);
    expect(text).toEqual({ descriptionJa: "書きかけ" });
    // BASE's price moved meanwhile: the new one is shown, the typed text stays.
    expect(withKept({ ...saved, price: "21000" }, { text })).toEqual({ ...saved, price: "21000", descriptionJa: "書きかけ" });
  });

  it("keeps a field emptied on purpose, and nothing when only a space was added to a title", () => {
    expect(typedText({ ...saved, descriptionJa: "" }, saved)).toEqual({ descriptionJa: "" });
    expect(typedText({ ...saved, titleJa: "見本の腕輪 " }, saved)).toEqual({});
    expect(withKept(saved, NOTHING_KEPT)).toEqual(saved);
  });

  it("drops a typed stock figure once the stock has moved", () => {
    const kept = { stock: { seen: 3, typed: "5" } };
    expect(stockShown(3, kept)).toBe("5");
    expect(stockShown(2, kept)).toBe("2");
    expect(stockShown(null, kept)).toBe("");
  });

  it("counts a stock figure that cannot be read as typed, and neither the same number nor an emptied field", () => {
    expect(["1個x", "２", "10000", "0"].map((t) => stockTyped(1, typedNumber(t)))).toEqual([true, true, true, true]);
    expect(["1", " １ ", ""].map((t) => stockTyped(1, typedNumber(t)))).toEqual([false, false, false]);
    expect(stockTyped(null, 3)).toBe(false);
  });

  it("says which typed fields changed elsewhere meanwhile, and no others", () => {
    const text = { descriptionJa: "書きかけ", price: "25000" };
    const over = typedOver(text, {}, saved);
    expect(over).toEqual({ descriptionJa: "見本です。", price: "20000" });
    expect(changedMeanwhile({ text, over }, saved)).toEqual([]);
    const now = { ...saved, descriptionJa: "BASE で直した", titleJa: "BASE で直した名前" };
    expect(changedMeanwhile({ text, over }, now)).toEqual(["descriptionJa"]);
    // Drawn again with the new text under it: still the one the typing began over.
    expect(changedMeanwhile({ text, over: typedOver(text, over, now) }, now)).toEqual(["descriptionJa"]);
    // A field that was empty before the typing counts as well.
    const empty = { ...saved, descriptionJa: "" };
    expect(changedMeanwhile({ text, over: typedOver(text, typedOver(text, {}, empty), saved) }, saved)).toEqual(["descriptionJa"]);
  });

  it("forgets what a field was typed over once it is saved or put back", () => {
    const over = typedOver({ price: "25000" }, {}, saved);
    expect(typedOver({}, over, saved)).toEqual({});
    expect(typedOver({ price: "26000" }, {}, { ...saved, price: "25000" })).toEqual({ price: "25000" });
  });

  it("keeps the Japanese BASE refused, and lets go of the English that was saved with it", () => {
    const text = { descriptionJa: "長い説明", price: "25000", titleEn: "Better" };
    const all = Object.keys(saved) as Array<keyof EditText>;
    expect(withoutSaved(text, all.filter((k) => !(JAPANESE_KEYS as readonly string[]).includes(k)))).toEqual({ descriptionJa: "長い説明", price: "25000" });
    expect(withoutSaved(text, all)).toEqual({});
  });
});
