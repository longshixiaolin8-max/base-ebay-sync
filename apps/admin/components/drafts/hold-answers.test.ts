import { describe, expect, it } from "vitest";
import { answersToSave, answerShown, hasUnsavedAnswers, withoutSent, type TypedAnswers } from "./hold-answers";

const hold = { productId: "p1", missingAspects: ["Metal", "Style"], merchantAspects: { Style: "Chain" }, aspectOptions: undefined };

describe("answers typed for a product that waits", () => {
  it("are the ones to send, together with those saved before", () => {
    const typed = { p1: { Metal: " Silver " }, p2: { Metal: "Gold" } };
    expect(hasUnsavedAnswers(hold, typed)).toBe(true);
    expect(answersToSave(hold, typed)).toEqual({ Metal: "Silver", Style: "Chain" });
    expect(answerShown(hold, typed, "Metal")).toBe(" Silver ");
  });

  it("are not unsaved when nothing differs from what is saved: spaces, the same word, another product's", () => {
    const same: TypedAnswers[] = [{}, { p1: { Metal: "  " } }, { p1: { Style: "Chain " } }, { p2: { Metal: "Gold" } }];
    for (const typed of same) expect(hasUnsavedAnswers(hold, typed), JSON.stringify(typed)).toBe(false);
  });

  it("count one emptied after it was saved, and send it as taken away", () => {
    const typed = { p1: { Style: "" } };
    expect(hasUnsavedAnswers(hold, typed)).toBe(true);
    expect(answersToSave(hold, typed)).toEqual({ Style: "" });
  });

  it("let go of what was sent, and keep what was typed while it was on its way", () => {
    const typed = { p1: { Metal: "Silver", Style: "Beaded" }, p2: { Metal: "Gold" } };
    expect(withoutSent(typed, "p1", { Metal: "Silver", Style: "Chain" })).toEqual({ p1: { Style: "Beaded" }, p2: { Metal: "Gold" } });
  });
});
