import { describe, expect, it } from "vitest";
import { photoAddEnd, photoAddProblem, photoAddSites } from "./photo-add";

describe("adding photos to a product", () => {
  it("stops at 20 photos, and says how many still fit", () => {
    expect(photoAddProblem(17, 3)).toBeNull();
    expect(photoAddProblem(18, 3)).toContain("あと2枚");
    expect(photoAddProblem(20, 1)).toContain("外してから");
  });

  it("names the shops the photos go out to", () => {
    expect(photoAddSites("base", true)).toBe("BASE と eBay");
    expect(photoAddSites("app_on_base", false)).toBe("BASE");
    expect(photoAddSites("here", true)).toBe("eBay");
    expect(photoAddSites("here", false)).toBeNull();
  });

  it("never calls a stopped run finished, and says how many went in", () => {
    expect(photoAddEnd(3, 3, true, null)).toEqual({ text: "写真を3枚足しました。eBay にも送りました(反映まで数分かかります)。", ok: true });
    expect(photoAddEnd(1, 3, false, "だめでした。")).toEqual({ text: "3枚のうち1枚を足したところで止まりました。だめでした。", ok: false });
    expect(photoAddEnd(0, 3, true, "だめでした。")).toEqual({ text: "だめでした。", ok: false });
  });
});
