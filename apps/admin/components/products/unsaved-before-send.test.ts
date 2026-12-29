import { describe, expect, it } from "vitest";
import { NOTHING_KEPT } from "./kept-edit";
import { unsavedBeforeSend } from "./unsaved-before-send";

describe("what is typed and not saved, before a listing goes to eBay", () => {
  it("stops nothing when everything is saved", () => {
    expect(unsavedBeforeSend(NOTHING_KEPT, false)).toBeNull();
  });

  it("names the part of the page to save", () => {
    const edit = { text: { titleEn: "New Title" }, stock: null };
    expect(unsavedBeforeSend(edit, false)).toMatch(/^「商品を編集」に、/);
    expect(unsavedBeforeSend(NOTHING_KEPT, true)).toMatch(/^「仕入れ値と送料」に、/);
    expect(unsavedBeforeSend(edit, true)).toMatch(/^「商品を編集」と「仕入れ値と送料」に、/);
  });

  it("counts a box that was emptied, and a stock of 0", () => {
    expect(unsavedBeforeSend({ text: { titleEn: "" }, stock: null }, false)).not.toBeNull();
    expect(unsavedBeforeSend({ ...NOTHING_KEPT, stock: { seen: 1, typed: "0" } }, false)).not.toBeNull();
  });
});
