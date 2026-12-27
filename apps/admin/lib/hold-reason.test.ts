import { AUTO_PUBLISH_HOLD_LABELS, PRICE_HOLD_LABELS } from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { holdReasonText } from "./hold-reason";

describe("holdReasonText", () => {
  it("has the words of every reason auto-publish and the price check can give", () => {
    for (const [reason, label] of Object.entries({ ...AUTO_PUBLISH_HOLD_LABELS, ...PRICE_HOLD_LABELS })) expect(holdReasonText(reason)).toBe(label);
    expect(holdReasonText("plan_limit_reached")).toBe("ご利用のプランの上限に達しました");
  });

  it("gives nothing for one it does not know, never the code", () => {
    expect(holdReasonText("something_new")).toBeNull();
    expect(holdReasonText("constructor")).toBeNull();
  });
});
