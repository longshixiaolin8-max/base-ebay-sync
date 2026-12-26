import { describe, expect, it } from "vitest";
import type { ProfitPreviewData } from "../drafts/ProfitPreview";
import { needsMarginPrice, priceAdvice } from "./price-advice";

const at = (priceUsdCents: number, netJpy: number) => ({ priceUsdCents, netJpy, profitJpy: 0 });
const settings = (current: ReturnType<typeof at> | null): ProfitPreviewData => ({
  ok: true, floorUsdCents: 45_000, targetUsdCents: 49_900, atFloor: at(45_000, 56_500), atTarget: at(49_900, 61_600), current, pausedReason: null, fxRateDate: null,
});
const held = (reason: string, message: string): ProfitPreviewData => ({ ok: false, reasons: [reason], messages: [message] });

describe("a new price for a listing on eBay", () => {
  it("is the one the shop's settings give, never the older calculation", () => {
    expect(priceAdvice(settings(at(42_000, 53_000)), { recommendedPriceUsd: 412.5 }, 42_000)).toEqual({
      kind: "change", usdCents: 49_900, netJpy: 61_600, nowUsdCents: 42_000, nowNetJpy: 53_000,
    });
    expect(needsMarginPrice(settings(null))).toBe(false);
  });

  it("offers nothing to press when eBay already has that price", () => {
    expect(priceAdvice(settings(at(49_900, 61_600)), null, 49_900)).toMatchObject({ kind: "keep" });
    expect(priceAdvice(settings(null), null, 49_900)).toMatchObject({ kind: "keep" });
  });

  it("says why when the settings cannot decide, even if the older calculation could", () => {
    const fx = held("fx_unavailable", "最新の為替レートを取得できませんでした");
    expect(needsMarginPrice(fx)).toBe(false);
    expect(priceAdvice(fx, { recommendedPriceUsd: 412.5 }, 42_000)).toMatchObject({ kind: "none", reason: expect.stringContaining("為替") });
  });

  it("uses the older calculation only for a shop without settings", () => {
    const none = held("profit_policy_missing", "x");
    expect(needsMarginPrice(none)).toBe(true);
    expect(priceAdvice(none, { recommendedPriceUsd: 412.5 }, 42_000)).toEqual({ kind: "change", usdCents: 41_250, netJpy: null, nowUsdCents: 42_000, nowNetJpy: null });
    expect(priceAdvice(none, null, 42_000)).toMatchObject({ kind: "none", reason: expect.stringContaining("自動出品の設定") });
    expect(priceAdvice(null, null, 42_000)).toMatchObject({ kind: "none" });
  });
});
