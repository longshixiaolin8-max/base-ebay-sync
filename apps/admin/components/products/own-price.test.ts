import { describe, expect, it } from "vitest";
import type { ProfitPreviewData } from "../drafts/ProfitPreview";
import { canKeepPrice, canSetOwnPrice, changedPriceChoices, farApart, ownPrice } from "./own-price";

const at = (priceUsdCents: number) => ({ priceUsdCents, netJpy: 0, profitJpy: 0 });
const settings: ProfitPreviewData = { ok: true, floorUsdCents: 45_000, targetUsdCents: 49_900, atFloor: at(45_000), atTarget: at(49_900), current: at(49_900), pausedReason: null, fxRateDate: null };
const without = (reason: string): ProfitPreviewData => ({ ok: false, reasons: [reason], messages: ["x"] });

describe("a price that is not the one this service sent", () => {
  const changed = { ebayUsdCents: 40_000, sentUsdCents: 49_900 };
  it("offers both, but never one under the lowest profit", () => {
    expect(changedPriceChoices(settings, { ...changed, ebayUsdCents: 47_000 })).toEqual({ back: true, keep: true, note: null });
    expect(changedPriceChoices(settings, changed)).toEqual({ back: true, keep: false, note: expect.stringContaining("$400.00 は、") });
    expect(changedPriceChoices(settings, { ebayUsdCents: 60_000, sentUsdCents: 40_000 })).toMatchObject({ back: false, keep: true, note: expect.stringContaining("$400.00") });
  });
  it("offers nothing the server would refuse when the settings cannot decide", () => {
    expect(changedPriceChoices(without("fx_missing"), changed)).toMatchObject({ back: false, keep: false, note: expect.stringContaining("価格設定") });
    expect(changedPriceChoices(null, changed)).toMatchObject({ back: false, keep: false });
    expect(changedPriceChoices(without("profit_policy_missing"), changed)).toEqual({ back: true, keep: true, note: null });
  });
});

describe("the seller's own price for a listing on eBay", () => {
  it("is taken as typed, in dollars and cents", () => {
    expect(["520", "$520.00", "５２０", " 520 "].map((t) => ownPrice(t, settings, 49_900))).toEqual(Array(4).fill({ kind: "ok", usdCents: 52_000, caution: null }));
    expect(ownPrice("1,049.99", settings, 90_000)).toMatchObject({ usdCents: 104_999 });
    expect(ownPrice("19.99", without("profit_policy_missing"), null)).toEqual({ kind: "ok", usdCents: 1_999, caution: null });
  });

  it("is never yen, nothing, a minus or a percentage", () => {
    for (const t of ["56000円", "¥56,000", "￥500"]) expect(ownPrice(t, null, null), t).toMatchObject({ kind: "problem", text: expect.stringContaining("円ではなく") });
    for (const t of ["0", "-5", "abc", "10%", "１０％", "0.001", "5,2"]) expect(ownPrice(t, null, null), t).toMatchObject({ kind: "problem" });
    expect(ownPrice("", settings, null)).toEqual({ kind: "empty" });
  });

  it("does not go under the lowest profit, nor send what eBay has", () => {
    expect(ownPrice("449.99", settings, 49_900)).toMatchObject({ kind: "problem", text: expect.stringContaining("$450.00") });
    expect(ownPrice("450", settings, 49_900)).toMatchObject({ kind: "ok" });
    expect(ownPrice("499", settings, 49_900)).toMatchObject({ kind: "problem", text: expect.stringContaining("同じ") });
  });

  it("asks to look again at a price far from the present one", () => {
    expect(ownPrice("5200", settings, 49_900)).toMatchObject({ caution: expect.stringContaining("打ち間違い") });
    expect(ownPrice("50", without("profit_policy_missing"), 10_000)).toMatchObject({ caution: expect.any(String) });
    expect(ownPrice("51", without("profit_policy_missing"), 10_000)).toMatchObject({ caution: null });
  });

  it("can be the one eBay has, unless that is under the lowest profit", () => {
    expect([45_000, 44_999].map((c) => canKeepPrice(settings, c))).toEqual([true, false]);
    expect([without("profit_policy_missing"), without("fx_unavailable"), null].map((p) => canKeepPrice(p, 100))).toEqual([true, false, false]);
  });

  it("is far from another at double or half", () => {
    expect([[100, 200], [200, 100], [100, 199], [100, 51]].map(([a, b]) => farApart(a!, b!))).toEqual([true, true, false, false]);
  });

  it("is offered when it would be sent: with settings that work, or none", () => {
    expect([settings, without("profit_policy_missing"), without("fx_unavailable"), null].map(canSetOwnPrice)).toEqual([true, true, false, false]);
  });
});
