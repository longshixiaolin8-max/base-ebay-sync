import { describe, expect, it } from "vitest";
import { ApiError } from "./api-client";
import { putAwayQuestion, putAwayResult, stopsPuttingAway, toPutAway } from "./gone-from-base";

const row = (over: object) => ({ title: "見本", sourceChannel: "base", status: "active", baseListingState: "gone", ...over });

describe("putting away products BASE no longer has", () => {
  it("takes only those BASE does not have, and not a hidden one, one already put away or one made here", () => {
    const rows = [row({ title: "a" }), row({ baseListingState: "published" }), row({ baseListingState: "hidden" }), row({ baseListingState: null }), row({ status: "archived" }), row({ sourceChannel: "ebay" })];
    expect(toPutAway(rows).map((r) => r.title)).toEqual(["a"]);
  });

  it("names what is put away, and says how many more", () => {
    const text = putAwayQuestion(["1", "2", "3", "4", "5", "6", "7"]);
    expect(text).toContain("7件");
    expect(text).toContain("・5\nほか2件");
    expect(putAwayQuestion(["1"])).not.toContain("ほか");
  });

  it("stops at what every other product would be told too, not at one product's own reason", () => {
    const refused = (status: number, error: string) => new ApiError(status, JSON.stringify({ error, message: "" }));
    for (const e of [refused(409, "base_unread"), refused(409, "base_not_connected"), refused(429, "base_quota"), refused(401, "sign_in_required"), refused(500, "internal_error"), new Error("no answer")]) {
      expect(stopsPuttingAway(e)).toBe(true);
    }
    for (const e of [refused(409, "on_ebay"), refused(409, "still_on_base"), refused(409, "job_in_progress"), refused(404, "product_not_found"), new ApiError(409, "not json")]) {
      expect(stopsPuttingAway(e)).toBe(false);
    }
  });

  it("says what was done, refused and not tried", () => {
    expect(putAwayResult(3, [], 0)).toBe("3件を片づけました");
    expect(putAwayResult(0, ["a: x"], 4)).toBe("1件は片づけられませんでした — a: x。残りの4件は、まだ試していません");
    expect(putAwayResult(1, ["a", "b", "c", "d"], 0)).toBe("1件を片づけました。4件は片づけられませんでした — a / b / c / ほか1件");
  });
});
