import { z } from "zod";

/**
 * Confidence level for a factual claim the AI is not equipped to verify on its own
 * (brand authenticity, material composition, exact size standard, ...).
 *
 * The AI must NEVER silently assert a fact it cannot verify from the source text/images.
 * "confirmed" is only allowed when the claim is copied verbatim from BASE's own product
 * data (i.e. the merchant already stated it) — the AI is not permitted to upgrade an
 * "unknown" to "confirmed" by inference or guesswork.
 */
export const ConfidenceLevel = z.enum(["confirmed", "uncertain", "unknown"]);
export type ConfidenceLevel = z.infer<typeof ConfidenceLevel>;

export const AIConfidenceFlags = z.object({
  brand: ConfidenceLevel,
  material: ConfidenceLevel,
  size: ConfidenceLevel,
  authenticity: ConfidenceLevel,
  condition: ConfidenceLevel,
});
export type AIConfidenceFlags = z.infer<typeof AIConfidenceFlags>;

/**
 * eBay's own Sell Inventory API condition enum (ConditionEnum). Reusing eBay's own
 * defined values here isn't guessing a fact about the product -- the model still has to
 * pick which one the source text actually supports (see the prompt's condition rule) --
 * it's just naming the closed set of values the downstream createListing/updateListing
 * call is allowed to send.
 */
export const ItemCondition = z.enum([
  "NEW",
  "LIKE_NEW",
  "NEW_OTHER",
  "NEW_WITH_DEFECTS",
  "CERTIFIED_REFURBISHED",
  "EXCELLENT_REFURBISHED",
  "VERY_GOOD_REFURBISHED",
  "GOOD_REFURBISHED",
  "SELLER_REFURBISHED",
  "USED_EXCELLENT",
  "USED_VERY_GOOD",
  "USED_GOOD",
  "USED_ACCEPTABLE",
  "FOR_PARTS_OR_NOT_WORKING",
  // eBay's newer 3-tier "pre-owned" grading scale used by fashion/jewelry categories
  // instead of the generic USED_* scale above (confirmed live via
  // EbayAdapter.getConditionPolicies -- category 262003 only accepts these plus NEW*).
  "PRE_OWNED_EXCELLENT",
  // Not one of eBay's values (see ebayConditionValue); kept so older drafts still read.
  "PRE_OWNED_GOOD",
  "PRE_OWNED_FAIR",
]);
export type ItemCondition = z.infer<typeof ItemCondition>;

/**
 * Structured output the AI generation service must produce. Any field the model is not
 * confident about must be null with the matching confidenceFlags entry set to "uncertain"
 * or "unknown" — never a fabricated guess. See packages/ai/src/guardrail.ts for the
 * validation that enforces this contract at runtime.
 */
export const AIGeneratedListing = z.object({
  titleEn: z.string().min(1).max(80),
  descriptionHtmlEn: z.string().min(1),
  categoryCandidates: z.array(z.object({ ebayCategoryId: z.string(), label: z.string() })).min(1),
  itemSpecifics: z.record(z.string(), z.string().nullable()),
  /** Not asked for any more: eBay has no field for them and nothing reads them. An older answer may still hold some. */
  seoKeywords: z.array(z.string()).default([]),
  suggestedPriceUsd: z.number().positive().nullable(),
  /** Must be derived from what the source text actually says; see guardrail.ts. */
  condition: ItemCondition,
  confidenceFlags: AIConfidenceFlags,
  /** True whenever any confidenceFlags entry is not "confirmed" — forces human review. */
  needsHumanReview: z.boolean(),
  reviewNotes: z.array(z.string()).default([]),
});
export type AIGeneratedListing = z.infer<typeof AIGeneratedListing>;

/**
 * Consistency check between an AI-drafted listing's itemSpecifics and eBay's real,
 * per-category required aspects (fetched live via EbayAdapter.getRequiredItemAspects —
 * never guessed). A missing aspect here means an eBay publish attempt is *known* to fail
 * before spending the API call on it, rather than surfacing only as a live 400.
 */
export function findMissingRequiredAspects(
  itemSpecifics: Record<string, string | null>,
  requiredAspectNames: string[],
): string[] {
  return requiredAspectNames.filter((name) => !itemSpecifics[name]);
}

/**
 * eBay itself endorses a small set of standard placeholder values for a required aspect the
 * seller genuinely doesn't know -- using one is expected, correct practice, not a
 * fabrication, and is often simply true for this platform's second-hand goods. This is
 * deliberately narrow (Brand only): "Unbranded" is a real, common answer for jewelry/
 * accessories with no maker's mark, but the same reasoning doesn't extend to most other
 * required aspects (e.g. a jewelry "Type" or "Metal" is informative, not fillable with a
 * generic placeholder without misleading the buyer) -- add another entry here only when a
 * standard eBay placeholder is *actually correct*, not merely available.
 *
 * Only ever fills a gap still null after guardrail.ts's anti-hallucination null-out --
 * never overrides a real, already-known value.
 */
const STANDARD_ASPECT_FALLBACKS: Record<string, string> = {
  Brand: "Unbranded",
};

export function applyStandardAspectFallbacks(
  itemSpecifics: Record<string, string | null>,
  requiredAspectNames: string[],
): Record<string, string | null> {
  const result = { ...itemSpecifics };
  for (const name of requiredAspectNames) {
    if (!result[name] && STANDARD_ASPECT_FALLBACKS[name]) {
      result[name] = STANDARD_ASPECT_FALLBACKS[name];
    }
  }
  return result;
}

export const InquiryReplyDraft = z.object({
  replyEn: z.string().min(1),
  replyJa: z.string().min(1),
  needsHumanReview: z.boolean(),
  reviewNotes: z.array(z.string()).default([]),
});
export type InquiryReplyDraft = z.infer<typeof InquiryReplyDraft>;

/**
 * Item #6 of the commercial-features round ("SNS管理" -- AI台本生成). A short-video script
 * only -- this platform has no video-generation or social-posting integration, so the script
 * is always a human-reviewed draft a person actually records/posts from (see
 * @ai-ec/db's sns-content.ts markSnsStatus for the human-confirmed posting flags).
 */
export const SnsScriptDraft = z.object({
  scriptText: z.string().min(1),
  needsHumanReview: z.boolean(),
  reviewNotes: z.array(z.string()).default([]),
});
export type SnsScriptDraft = z.infer<typeof SnsScriptDraft>;

/**
 * Item #5 of the commercial-features round ("滞留商品管理" -- AI改善提案). A tactical
 * suggestion only (e.g. "price cut", "reshoot photos") -- never a fact about the product
 * itself, and never auto-applied: any resulting price change or re-listing still goes through
 * this platform's existing human-approval gates (see ebay-sync-worker's publish()/update()).
 */
export const StaleProductSuggestion = z.object({
  suggestion: z.string().min(1),
  suggestedActions: z.array(z.string()).default([]),
});
export type StaleProductSuggestion = z.infer<typeof StaleProductSuggestion>;

/**
 * A per-draft confidence score (0-100) derived from confidenceFlags -- the fraction of
 * tracked fields (brand/material/size/authenticity/condition, see the prompt above) the AI
 * marked "confirmed". Not a value stored anywhere; a real, honest summary of real categorical
 * data, computed the same way by both admin-api (AI出品下書き画面's KPI row) and the admin
 * frontend (the drafts list, products/detail's diagnostics panel), rather than each
 * reimplementing this one formula. Returns 100 when there are no tracked fields at all
 * (nothing to be unconfident about).
 */
export function draftConfidenceScore(confidenceFlags: Record<string, string>): number {
  const values = Object.values(confidenceFlags);
  if (values.length === 0) return 100;
  const confirmed = values.filter((v) => v === "confirmed").length;
  return Math.round((confirmed / values.length) * 100);
}
