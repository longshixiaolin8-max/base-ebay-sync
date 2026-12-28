import { describe, expect, it } from "vitest";
import { baseSaleProfit, computePriceBands, profitAtPrice, DEFAULT_REPRICING_POLICY, type ProfitPolicy } from "@ai-ec/core";
import type { ProfitPreviewData } from "./ProfitPreview";
import { priceBreakdown } from "./price-breakdown";

const now = new Date("2026-12-27T03:00:00Z");
const fx = { usdPerJpy: 1 / 154, rateDate: "2026-12-26", fetchedAt: now };
const policy: ProfitPolicy = {
  ebayFees: [
    { label: "a", rateBps: 1530, fixedUsdCents: 40 },
    { label: "b", rateBps: 135, fixedUsdCents: 0 },
  ],
  payoutFxSpreadBps: 325,
  costBasis: "base_price",
  baseFeeRateBps: 660,
  baseFeeFixedJpy: 40,
  baseFeesSet: true,
  minimumProfitJpy: 0,
  targetMarkupBps: 0,
  repricing: DEFAULT_REPRICING_POLICY,
  confirmedAt: now.toISOString(),
};

/** The answer of /profit-preview, from the real calculation. */
function preview(over: Partial<ProfitPolicy> = {}, intlShipping: { jpy: number } | { usdCents: number } = { jpy: 2500 }): Extract<ProfitPreviewData, { ok: true }> {
  const p = { ...policy, ...over };
  const product = { priceJpy: 56_000, costJpy: 20_000, intlShipping, domesticShippingJpy: null };
  const r = computePriceBands(p, product, fx, now);
  if (!r.ok) throw new Error(r.reasons.join());
  const at = (c: number) => profitAtPrice(r.bands, c);
  const base = baseSaleProfit(p, product);
  const payout = r.bands.payoutJpyPerUsdMicros / 1_000_000;
  return {
    ok: true,
    costBasis: p.costBasis,
    floorUsdCents: r.bands.floorUsdCents,
    targetUsdCents: r.bands.targetUsdCents,
    basisJpy: r.bands.basisJpy,
    atFloor: at(r.bands.floorUsdCents),
    atTarget: at(r.bands.targetUsdCents),
    atDouble: at(r.bands.targetUsdCents * 2),
    current: null,
    pausedReason: null,
    fxRateDate: fx.rateDate,
    rates: { usDutyBps: p.usDutyBps ?? null, jpyPerUsd: 154, payoutJpyPerUsd: payout, shippingJpy: Math.round((r.bands.intlShippingUsdCents * payout) / 100), buyerShippingUsdCents: r.bands.model.ebayBuyerShippingUsdCents },
    baseSale: base.ok ? { ok: true } : { ok: false, reasons: base.reasons },
  };
}
const price = (p: { targetUsdCents: number }, times = 1) => ((p.targetUsdCents * times) / 100).toFixed(2);

describe("price breakdown", () => {
  it("adds up to the take-home, at the suggested price and at one of the seller's own", () => {
    const p = preview();
    for (const input of [price(p), price(p, 1.3), price(p, 2)]) {
      const b = priceBreakdown(p, input)!;
      expect(b.rows.reduce((s, r) => s + r.jpy, 0)).toBe(b.netJpy);
      const usd = Number(input);
      const fee = -b.rows.find((r) => r.label === "eBay の手数料")!.jpy;
      // The fees of the settings: 16.65% and $0.40, in yen as they are paid out.
      expect(Math.abs(fee - (usd * 0.1665 + 0.4) * p.rates!.payoutJpyPerUsd)).toBeLessThan(5);
    }
  });

  it("puts the American duty into the price, so a sale there leaves what BASE leaves", () => {
    const [plain, duty] = [preview(), preview({ usDutyBps: 1250 })];
    expect(duty.targetUsdCents).toBeGreaterThan(plain.targetUsdCents);
    const b = priceBreakdown(duty, price(duty))!;
    expect(b.rows.reduce((s, r) => s + r.jpy, 0)).toBe(b.netJpy);
    expect(b.netJpy).toBeGreaterThanOrEqual(52_264);
    expect(b.netJpy).toBeLessThan(52_274);
    const row = b.rows.find((r) => r.label === "アメリカの関税")!;
    expect(Math.abs(-row.jpy - (duty.targetUsdCents / 100) * 0.125 * duty.rates!.payoutJpyPerUsd)).toBeLessThan(2);
    expect(b.usDutyMissing).toBe(false);
    // The fee row is eBay's alone.
    const fee = -b.rows.find((r) => r.label === "eBay の手数料")!.jpy;
    expect(Math.abs(fee - ((duty.targetUsdCents / 100) * 0.1665 + 0.4) * duty.rates!.payoutJpyPerUsd)).toBeLessThan(5);
    // Without it, the price a seller gets today: the duty comes out of what is left.
    expect(priceBreakdown(plain, price(plain))!.usDutyMissing).toBe(true);
    // Stated as none is not a gap.
    expect(priceBreakdown(preview({ usDutyBps: 0 }), "500")).toMatchObject({ usDutyMissing: false });
  });

  it("shows the shipping a buyer pays on top, and still adds up", () => {
    const [free, paid] = [preview({ usDutyBps: 1250 }), preview({ usDutyBps: 1250, ebayBuyerShipping: { policyId: "f", usdCents: 1500 } })];
    const [a, b] = [priceBreakdown(free, price(free))!, priceBreakdown(paid, price(paid))!];
    expect(b.rows.map((r) => r.label).slice(0, 2)).toEqual(["買い手が払う値段", "買い手が払う送料"]);
    expect(b.rows.reduce((s, r) => s + r.jpy, 0)).toBe(b.netJpy);
    expect(b.rows[0]!.jpy + b.rows[1]!.jpy).toBe(a.rows[0]!.jpy);
    expect(b.rows.slice(2)).toEqual(a.rows.slice(1));
    expect(a.rows.map((r) => r.label)).not.toContain("買い手が払う送料");
  });

  it("shows the shipping as it was entered, and what BASE leaves next to it", () => {
    const b = priceBreakdown(preview(), price(preview()))!;
    expect(Math.abs(b.rows.find((r) => r.label === "海外送料")!.jpy + 2500)).toBeLessThanOrEqual(2);
    expect(b.baseNetJpy).toBe(52_264);
    expect(b.netJpy - b.baseNetJpy!).toBeLessThan(10);
    expect(b.baseFeesMissing).toBe(false);
  });

  it("says when BASE's fees were never entered, only where the price starts from BASE", () => {
    const blank = { baseFeeRateBps: 0, baseFeeFixedJpy: 0, baseFeesSet: false };
    expect(priceBreakdown(preview(blank), "500")).toMatchObject({ baseFeesMissing: true, baseNetJpy: 56_000 });
    expect(priceBreakdown(preview({ ...blank, costBasis: "product_cost" }), "500")).toMatchObject({ baseFeesMissing: false, baseNetJpy: null });
    // Entered as 0 on purpose is a statement, not a gap.
    expect(priceBreakdown(preview({ ...blank, baseFeesSet: true }), "500")!.baseFeesMissing).toBe(false);
  });

  it("leaves out an exchange cost of zero, and shows nothing without the numbers", () => {
    expect(priceBreakdown(preview({ payoutFxSpreadBps: 0 }), "500")!.rows.map((r) => r.label)).not.toContain("ドルを円に替える費用");
    expect(priceBreakdown(preview(), "")).toBeNull();
    expect(priceBreakdown({ ...preview(), rates: undefined }, "500")).toBeNull();
    expect(priceBreakdown({ ok: false, reasons: [], messages: [] }, "500")).toBeNull();
  });
});
