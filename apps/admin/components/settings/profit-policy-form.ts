/**
 * V15 利益保護設定: form text <-> the API's ProfitPolicy body (integers: bps, cents, yen).
 * Pure so it is unit-tested; nothing here has a default fee -- an empty field is an error.
 */

import { plainNumber } from "../../lib/typed-number";
export interface FeeRow {
  label: string;
  ratePercent: string;
  fixedUsd: string;
}

export interface ProfitPolicyForm {
  fees: FeeRow[];
  payoutSpreadPercent: string;
  /** Duty prepaid on a sale to the United States; blank = not in the price. */
  usDutyPercent: string;
  costBasis: "product_cost" | "base_price";
  baseFeePercent: string;
  baseFeeFixedJpy: string;
  minimumProfitJpy: string;
  targetMarkupPercent: string;
  repricingEnabled: boolean;
  maxIncreasePercent: string;
  maxDecreasePercent: string;
  driftPercent: string;
  markdownEnabled: boolean;
  markdownAfterDays: string;
  markdownStepPercent: string;
  markdownEveryDays: string;
  maxChangesPerDay: string;
  onLoss: "hold" | "pause";
}

export interface ProfitPolicyBody {
  ebayFees: Array<{ label: string; rateBps: number; fixedUsdCents: number }>;
  payoutFxSpreadBps: number;
  usDutyBps?: number;
  costBasis: "product_cost" | "base_price";
  baseFeeRateBps: number;
  baseFeeFixedJpy: number;
  /** V2 9章: true when the two BASE fee numbers are the merchant's statement (also on product_cost). */
  baseFeesSet?: boolean;
  minimumProfitJpy: number;
  targetMarkupBps: number;
  repricing: {
    enabled: boolean;
    maxIncreaseBps: number;
    maxDecreaseBps: number;
    driftThresholdBps: number;
    markdown: { enabled: boolean; afterDays: number; stepBps: number; everyDays: number };
    maxChangesPerDay: number;
    onLoss: "hold" | "pause";
  };
  confirmedAt?: string;
}

export const EMPTY_FEE_ROW: FeeRow = { label: "", ratePercent: "", fixedUsd: "" };

/** Fees are blank (must be entered); only the safety limits of automatic repricing are prefilled. */
export const EMPTY_PROFIT_POLICY_FORM: ProfitPolicyForm = {
  fees: [{ ...EMPTY_FEE_ROW }],
  payoutSpreadPercent: "",
  usDutyPercent: "",
  costBasis: "product_cost",
  baseFeePercent: "",
  baseFeeFixedJpy: "",
  minimumProfitJpy: "",
  targetMarkupPercent: "",
  repricingEnabled: false,
  maxIncreasePercent: "10",
  maxDecreasePercent: "0",
  driftPercent: "3",
  markdownEnabled: false,
  markdownAfterDays: "30",
  markdownStepPercent: "5",
  markdownEveryDays: "14",
  maxChangesPerDay: "50",
  onLoss: "hold",
};

const pct = (bps: number) => String(bps / 100);

export function policyToForm(p: ProfitPolicyBody): ProfitPolicyForm {
  // Show BASE fees only when they were entered: a product_cost policy stores 0/0 for "not entered".
  const feesShown = p.baseFeesSet ?? p.costBasis === "base_price";
  return {
    fees: p.ebayFees.map((f) => ({ label: f.label, ratePercent: pct(f.rateBps), fixedUsd: String(f.fixedUsdCents / 100) })),
    payoutSpreadPercent: pct(p.payoutFxSpreadBps),
    usDutyPercent: p.usDutyBps === undefined ? "" : pct(p.usDutyBps),
    costBasis: p.costBasis,
    baseFeePercent: feesShown ? pct(p.baseFeeRateBps) : "",
    baseFeeFixedJpy: feesShown ? String(p.baseFeeFixedJpy) : "",
    minimumProfitJpy: String(p.minimumProfitJpy),
    targetMarkupPercent: pct(p.targetMarkupBps),
    repricingEnabled: p.repricing.enabled,
    maxIncreasePercent: pct(p.repricing.maxIncreaseBps),
    maxDecreasePercent: pct(p.repricing.maxDecreaseBps),
    driftPercent: pct(p.repricing.driftThresholdBps),
    markdownEnabled: p.repricing.markdown.enabled,
    markdownAfterDays: String(p.repricing.markdown.afterDays),
    markdownStepPercent: pct(p.repricing.markdown.stepBps),
    markdownEveryDays: String(p.repricing.markdown.everyDays),
    maxChangesPerDay: String(p.repricing.maxChangesPerDay),
    onLoss: p.repricing.onLoss,
  };
}

class FormError extends Error {}

function num(raw: string, label: string, scale: number, min: number, max: number): number {
  const t = plainNumber(raw).trim();
  if (t === "") throw new FormError(`${label}を入力してください（費用がない場合は0）。`);
  if (!/^\d+(\.\d+)?$/.test(t)) throw new FormError(`${label}は0以上の数値で入力してください。`);
  const v = Math.round(Number(t) * scale);
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new FormError(`${label}が範囲外です。`);
  return v;
}

/** The API body, or a Japanese message naming the first invalid field. */
export function formToPolicy(f: ProfitPolicyForm): { ok: true; body: ProfitPolicyBody } | { ok: false; error: string } {
  try {
    if (f.fees.length === 0) throw new FormError("eBayの手数料を1つ以上入力してください。");
    const ebayFees = f.fees.map((row, i) => {
      const label = (row.label.trim() || `手数料${i + 1}`).slice(0, 60);
      return {
        label,
        rateBps: num(row.ratePercent, `${label}の料率`, 100, 0, 5000),
        fixedUsdCents: num(row.fixedUsd, `${label}の固定額`, 100, 0, 10_000),
      };
    });
    const usDutyBps = f.usDutyPercent.trim() === "" ? undefined : num(f.usDutyPercent, "アメリカの関税", 100, 0, 5000);
    if (ebayFees.reduce((s, x) => s + x.rateBps, usDutyBps ?? 0) >= 10_000) throw new FormError("手数料と関税の合計が100%以上です。");
    const base = f.costBasis === "base_price";
    // base_price needs the BASE fees (its floor uses them). On product_cost they are optional and
    // only show what a BASE sale leaves; both blank = not entered (never read as a 0% fee).
    const feesEntered = base || f.baseFeePercent.trim() !== "" || f.baseFeeFixedJpy.trim() !== "";
    const baseFeeRateBps = feesEntered ? num(f.baseFeePercent, "BASEの手数料率", 100, 0, 5000) : 0;
    const baseFeeFixedJpy = feesEntered ? num(base || f.baseFeeFixedJpy.trim() !== "" ? f.baseFeeFixedJpy : "0", "BASEの固定手数料", 1, 0, 100_000) : 0;
    const body: ProfitPolicyBody = {
      ebayFees,
      payoutFxSpreadBps: num(f.payoutSpreadPercent, "受取時の為替差", 100, 0, 2000),
      ...(usDutyBps === undefined ? {} : { usDutyBps }),
      costBasis: f.costBasis,
      baseFeeRateBps,
      baseFeeFixedJpy,
      baseFeesSet: feesEntered,
      minimumProfitJpy: num(f.minimumProfitJpy, "最低利益額", 1, 0, 10_000_000),
      targetMarkupBps: num(f.targetMarkupPercent, "目標上乗せ率", 100, 0, 50_000),
      repricing: {
        enabled: f.repricingEnabled,
        maxIncreaseBps: num(f.maxIncreasePercent, "1回の値上げ上限", 100, 0, 5000),
        maxDecreaseBps: num(f.maxDecreasePercent, "1回の値下げ上限", 100, 0, 5000),
        driftThresholdBps: num(f.driftPercent, "価格見直しのしきい値", 100, 50, 5000),
        markdown: {
          enabled: f.markdownEnabled,
          afterDays: num(f.markdownAfterDays, "値下げ開始までの日数", 1, 7, 365),
          stepBps: num(f.markdownStepPercent, "1回の値下げ幅", 100, 50, 3000),
          everyDays: num(f.markdownEveryDays, "値下げの間隔", 1, 1, 90),
        },
        maxChangesPerDay: num(f.maxChangesPerDay, "1日の自動変更上限", 1, 1, 1000),
        onLoss: f.onLoss,
      },
    };
    return { ok: true, body };
  } catch (e) {
    if (e instanceof FormError) return { ok: false, error: e.message };
    throw e;
  }
}
