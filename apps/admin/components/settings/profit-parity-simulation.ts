import { plainNumber } from "../../lib/typed-number";
import { computeProfitParityPrice, type ProfitParityInput } from "@ai-ec/core/profit-parity";

export const FIELD_GROUPS = [
  { title: "BASEの販売条件（円）", fields: [
    { key: "basePrice", label: "商品価格", decimals: 0 },
    { key: "baseBuyerShipping", label: "購入者負担送料", decimals: 0 },
    { key: "baseFees", label: "販売・決済手数料の合計", decimals: 0 },
    { key: "baseShipping", label: "実際の国内送料・梱包費", decimals: 0 },
    { key: "baseOther", label: "その他の販売費用", decimals: 0 },
  ] },
  { title: "eBayの販売条件（USD）", fields: [
    { key: "ebayBuyerShipping", label: "購入者負担送料（ドル）", decimals: 2 },
    { key: "ebayShipping", label: "実際の海外送料・梱包費（ドル）", decimals: 2 },
    { key: "ebayOther", label: "その他費用・出品者負担関税等（ドル）", decimals: 2 },
    { key: "feeRate", label: "共通手数料対象額に対する合計料率（%）", decimals: 2 },
    { key: "feeFixed", label: "固定手数料（ドル）", decimals: 2 },
    { key: "extraFeeBase", label: "売上以外の追加手数料対象額（税等、ドル）", decimals: 2 },
    { key: "fx", label: "実効受取為替（1ドルあたりの円、両替費用控除後）", decimals: 6 },
  ] },
] as const;

type Field = (typeof FIELD_GROUPS)[number]["fields"][number];
type FieldKey = Field["key"];
export type ParityForm = Record<FieldKey, string> & { acquisitionCost: string };

export const EMPTY_PARITY_FORM: ParityForm = {
  basePrice: "", baseBuyerShipping: "", baseFees: "", baseShipping: "", baseOther: "",
  ebayBuyerShipping: "", ebayShipping: "", ebayOther: "", feeRate: "", feeFixed: "",
  extraFeeBase: "", fx: "", acquisitionCost: "",
};

/** Fictional example only. Never use these as actual fee defaults. */
export const EXAMPLE_PARITY_FORM: ParityForm = {
  basePrice: "10000", baseBuyerShipping: "0", baseFees: "700", baseShipping: "500", baseOther: "0",
  ebayBuyerShipping: "0", ebayShipping: "15", ebayOther: "0", feeRate: "15", feeFixed: "0.40",
  extraFeeBase: "0", fx: "150", acquisitionCost: "5000",
};

function scaledInteger(raw: string, decimals: number, label: string): number {
  const value = plainNumber(raw).trim();
  // Decimal string conversion avoids binary floating-point rounding of money.
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(value)) {
    throw new RangeError(`${label}を入力してください（不明な場合は計算できません）。`);
  }
  const [whole = "", fractional = ""] = value.split(".");
  if (fractional.length > decimals) throw new RangeError(`${label}の小数桁数が多すぎます。`);
  const scaled = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fractional.padEnd(decimals, "0") || "0");
  if (scaled > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${label}が大きすぎます。`);
  return Number(scaled);
}

export function simulateProfitParity(form: ParityForm) {
  const values = {} as Record<FieldKey, number>;
  for (const group of FIELD_GROUPS) {
    for (const field of group.fields) values[field.key] = scaledInteger(form[field.key], field.decimals, field.label);
  }
  if (values.basePrice <= 0 || values.fx <= 0 || values.feeRate >= 10000) {
    throw new RangeError("商品価格・為替は正の数、手数料率は100%未満にしてください。");
  }
  const input: ProfitParityInput = {
    baseItemPriceJpy: values.basePrice,
    baseBuyerShippingJpy: values.baseBuyerShipping,
    baseFeesJpy: values.baseFees,
    baseFulfillmentCostJpy: values.baseShipping,
    baseOtherCostJpy: values.baseOther,
    ebayBuyerShippingUsdCents: values.ebayBuyerShipping,
    ebayFulfillmentCostUsdCents: values.ebayShipping,
    ebayOtherCostUsdCents: values.ebayOther,
    payoutJpyPerUsdMicros: values.fx,
    ebayFees: [{ rateBps: values.feeRate, fixedUsdCents: values.feeFixed, additionalFeeBaseUsdCents: values.extraFeeBase }],
  };
  const acquisitionCost = form.acquisitionCost.trim() === "" ? null : scaledInteger(form.acquisitionCost, 0, "仕入れ値");
  const result = computeProfitParityPrice(input);
  return {
    ...result,
    baseProfitJpy: acquisitionCost === null ? null : result.baseNetJpy - acquisitionCost,
    ebayProfitJpy: acquisitionCost === null ? null : result.estimatedEbayNetJpy - acquisitionCost,
  };
}
