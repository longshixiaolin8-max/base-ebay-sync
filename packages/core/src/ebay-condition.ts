/**
 * Which conditions eBay takes differs by category (decision 114): books have four used grades,
 * jewelry and clothing three pre-owned ones, most others only "Used". A condition the category
 * does not have is refused when the listing is published, after the merchant approved it, so
 * it is checked before that.
 *
 * Numbers and names from eBay's own table ("Item condition ID and name values" and
 * ConditionEnum, developer.ebay.com, read 2026-12-26).
 */
export const EBAY_CONDITION_IDS: Readonly<Record<string, string>> = {
  NEW: "1000",
  NEW_OTHER: "1500",
  NEW_WITH_DEFECTS: "1750",
  CERTIFIED_REFURBISHED: "2000",
  EXCELLENT_REFURBISHED: "2010",
  VERY_GOOD_REFURBISHED: "2020",
  GOOD_REFURBISHED: "2030",
  SELLER_REFURBISHED: "2500",
  LIKE_NEW: "2750",
  PRE_OWNED_EXCELLENT: "2990",
  USED_EXCELLENT: "3000",
  PRE_OWNED_FAIR: "3010",
  USED_VERY_GOOD: "4000",
  USED_GOOD: "5000",
  USED_ACCEPTABLE: "6000",
  FOR_PARTS_OR_NOT_WORKING: "7000",
};

/** Only for sellers eBay approved, and never in the answer this service gets (it asks as an
 *  application, not as the seller), so their absence says nothing. */
const APPROVED_SELLERS_ONLY: ReadonlySet<string> = new Set(["2000", "2010", "2020", "2030"]);

const PRE_OWNED_GOOD = "PRE_OWNED_GOOD";

/**
 * eBay has no PRE_OWNED_GOOD: "Pre-owned - Good" is number 3000, sent as USED_EXCELLENT
 * (ConditionEnum's own note for apparel). Drafts written before this was known still hold it.
 */
export function ebayConditionValue(condition: string): string {
  return condition === PRE_OWNED_GOOD ? "USED_EXCELLENT" : condition;
}

/** One condition a category takes. `needsDetails`: eBay also requires details of its own for
 *  it (a trading card's grade), which this service cannot send yet. */
export interface CategoryCondition {
  conditionId: string;
  needsDetails: boolean;
}

export type ConditionCheck =
  /** Send `send`; it differs from the draft's when the category has a coarser scale. */
  | { status: "ok"; send: string }
  /** The merchant has to choose one of `allowed` (eBay's ConditionEnum values). */
  | { status: "not_allowed"; allowed: string[] }
  | { status: "needs_details" };

/** Grades between "used" ones that mean the same thing on the category's own scale. Anything
 *  that would need judging the item is absent: the merchant is asked. */
function sameOnCategoryScale(condition: string, ids: ReadonlySet<string>): string | null {
  if (!ids.has("3000") || ["4000", "5000", "6000"].some((id) => ids.has(id))) return null;
  const threeGrades = ids.has("2990") || ids.has("3010");
  // "Used" is the only used grade: every working used item is that. The grade stays in the text.
  if (!threeGrades) return ["USED_VERY_GOOD", "USED_GOOD", "USED_ACCEPTABLE", "PRE_OWNED_EXCELLENT"].includes(condition) ? "USED_EXCELLENT" : null;
  // Pre-owned Good = "light signs of wear"; Fair = "significant visible flaws, heavy wear".
  // USED_GOOD (使用感・傷あり) lies between the two.
  if (condition === "USED_VERY_GOOD") return "USED_EXCELLENT";
  if (condition === "USED_ACCEPTABLE" && ids.has("3010")) return "PRE_OWNED_FAIR";
  return null;
}

/** `category` is eBay's answer for the category; empty when it gave none, which blocks nothing. */
export function checkEbayCondition(condition: string, category: readonly CategoryCondition[]): ConditionCheck {
  const wanted = ebayConditionValue(condition);
  const id = EBAY_CONDITION_IDS[wanted];
  if (category.length === 0 || !id || APPROVED_SELLERS_ONLY.has(id)) return { status: "ok", send: wanted };
  const ids = new Set(category.map((c) => c.conditionId));
  const send = ids.has(id) ? wanted : sameOnCategoryScale(wanted, ids);
  if (send) {
    const taken = category.find((c) => c.conditionId === EBAY_CONDITION_IDS[send]);
    return taken?.needsDetails ? { status: "needs_details" } : { status: "ok", send };
  }
  const allowed = Object.keys(EBAY_CONDITION_IDS).filter((name) =>
    category.some((c) => c.conditionId === EBAY_CONDITION_IDS[name] && !c.needsDetails && !APPROVED_SELLERS_ONLY.has(c.conditionId)),
  );
  // Nothing left to choose: either details are needed for all of them, or eBay's answer holds
  // only numbers unknown here, which is no reason to stop a listing.
  if (allowed.length === 0) return category.some((c) => c.needsDetails) ? { status: "needs_details" } : { status: "ok", send: wanted };
  return { status: "not_allowed", allowed };
}
