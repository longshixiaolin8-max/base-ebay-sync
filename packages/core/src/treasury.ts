import { CONSUMPTION_TAX_RATE } from "./unit-economics.js";

/**
 * Revenue-Backed Treasury (V12 §11) and the funding half of Predictive Admission Control
 * (V12 §16). Pure functions: the inputs come from Stripe (balance, payouts) and from the
 * operator (bank balance, bills) -- this module never fetches anything and never spends.
 *
 * The rule it encodes: a successful charge is not cash. Money is spendable only once it
 * has reached the bank, and only after setting aside what is owed to someone else
 * (consumption tax, likely refunds and chargebacks, the next fixed bills already due).
 */

export interface TreasuryInputs {
  /** Bank balance confirmed by the operator (the API can't read the bank). */
  confirmedBankBalanceJpy: number;
  /** ISO date the operator confirmed it; stale confirmations are flagged. */
  bankBalanceConfirmedOn: string | null;
  /** Stripe balance available for payout (not yet in the bank). Informational only. */
  stripeAvailableJpy: number;
  /** Stripe balance still pending (charges not yet settled). Never spendable. */
  stripePendingJpy: number;
  /** Tax-inclusive charges collected this period that are still subject to tax filing. */
  taxableCollectedJpy: number;
  /** Bills received and not yet paid. */
  unpaidBillsJpy: number;
  /** Fixed costs that will be billed before the next payout lands (e.g. $30 of infra). */
  upcomingFixedCostsJpy: number;
}

export interface ReservePolicy {
  /** Fraction of the last month's gross set aside for refunds. */
  refundReserveRate: number;
  /** Fraction of the last month's gross set aside for chargebacks (and their fees). */
  chargebackReserveRate: number;
  /** Gross charged in the last month, the base for the two rates above. */
  lastMonthGrossJpy: number;
  /** Bank confirmations older than this many days make the result "stale". */
  maxConfirmationAgeDays: number;
}

export const DEFAULT_RESERVE_POLICY: Omit<ReservePolicy, "lastMonthGrossJpy"> = {
  refundReserveRate: 0.05,
  chargebackReserveRate: 0.02,
  maxConfirmationAgeDays: 7,
};

export interface TreasuryPosition {
  /** Cash that is ours to spend right now. Can be negative: a shortfall to fix first. */
  availableFundsJpy: number;
  consumptionTaxReserveJpy: number;
  refundReserveJpy: number;
  chargebackReserveJpy: number;
  fixedCostReserveJpy: number;
  unpaidBillsJpy: number;
  /** Money on its way (Stripe available + pending): shown, never counted as spendable. */
  inTransitJpy: number;
  /** True when no bank balance was confirmed or the confirmation is too old to rely on. */
  stale: boolean;
}

export function treasuryPosition(input: TreasuryInputs, policy: ReservePolicy, today: Date = new Date()): TreasuryPosition {
  const tax = (input.taxableCollectedJpy * CONSUMPTION_TAX_RATE) / (1 + CONSUMPTION_TAX_RATE);
  const refund = policy.lastMonthGrossJpy * policy.refundReserveRate;
  const chargeback = policy.lastMonthGrossJpy * policy.chargebackReserveRate;
  const available = input.confirmedBankBalanceJpy - tax - refund - chargeback - input.upcomingFixedCostsJpy - input.unpaidBillsJpy;
  const confirmedAt = input.bankBalanceConfirmedOn ? Date.parse(input.bankBalanceConfirmedOn) : Number.NaN;
  const ageDays = (today.getTime() - confirmedAt) / 86_400_000;
  return {
    availableFundsJpy: Math.floor(available),
    consumptionTaxReserveJpy: Math.ceil(tax),
    refundReserveJpy: Math.ceil(refund),
    chargebackReserveJpy: Math.ceil(chargeback),
    fixedCostReserveJpy: input.upcomingFixedCostsJpy,
    unpaidBillsJpy: input.unpaidBillsJpy,
    inTransitJpy: input.stripeAvailableJpy + input.stripePendingJpy,
    stale: !(ageDays >= 0 && ageDays <= policy.maxConfirmationAgeDays),
  };
}

export type AdmissionDecision =
  | { admit: true }
  | { admit: false; reason: "capacity" | "funds" | "stale_treasury" | "manual_review" | "upgrade_approval"; detail: string };

export interface AdmissionInputs {
  /** Utilization of the most constrained resource if the new contract is used to the max. */
  projectedPeakUtilization: number;
  /** Safety fraction (V12 §13: 0.7). Above it, new contracts wait. */
  safetyFraction: number;
  /** Extra monthly spend the new contract would force at maximum use (e.g. leaving a free
   *  tier), in yen. 0 when it fits the current tier. */
  incrementalFixedCostJpy: number;
  treasury: TreasuryPosition;
  /** Business contracts are always reviewed by a person before acceptance (V12 §16). */
  requiresManualReview: boolean;
}

/**
 * Whether a new contract can be accepted without putting existing customers at risk.
 * Existing customers come first: a contract that would push the most constrained resource
 * past the safety fraction waits, and one that would force spending the treasury can't
 * cover waits. Nothing here spends money or upgrades a plan -- it only says yes or not yet.
 */
export function admissionDecision(input: AdmissionInputs): AdmissionDecision {
  if (input.requiresManualReview) {
    return { admit: false, reason: "manual_review", detail: "Business契約は店舗数・商品数・eBay販売枠・必要処理能力を確認してから受け付けます" };
  }
  if (input.projectedPeakUtilization > input.safetyFraction) {
    if (input.incrementalFixedCostJpy <= 0) {
      return { admit: false, reason: "capacity", detail: `最大利用時の使用率${pct(input.projectedPeakUtilization)}が安全上限${pct(input.safetyFraction)}を超えます` };
    }
    if (input.treasury.stale) {
      return { admit: false, reason: "stale_treasury", detail: "銀行残高の確認が古いため、追加費用を伴う受付を判断できません" };
    }
    if (input.treasury.availableFundsJpy < input.incrementalFixedCostJpy) {
      return {
        admit: false,
        reason: "funds",
        detail: `必要な追加費用¥${Math.ceil(input.incrementalFixedCostJpy).toLocaleString("ja-JP")}に対して利用可能資金は¥${input.treasury.availableFundsJpy.toLocaleString("ja-JP")}です`,
      };
    }
    // Affordable, but it means a new paid contract or a bigger budget: that is the
    // operator's call (V12 §2, §12), never made automatically.
    return {
      admit: false,
      reason: "upgrade_approval",
      detail: `受付には月額約¥${Math.ceil(input.incrementalFixedCostJpy).toLocaleString("ja-JP")}の有料化が必要です(資金は足ります)。管理者の承認後に受け付けます`,
    };
  }
  return { admit: true };
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}
