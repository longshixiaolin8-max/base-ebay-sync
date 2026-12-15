import type { TokenUsage } from "./provider-pricing.js";
import { BUILTIN_GLOSSARY } from "./listing-glossary.js";
import { analyzeProduct, type RuleGap, type RuleSourceProduct } from "./rule-listing.js";

/**
 * V16 英語翻訳に特化した低原価の自動出品. When the only thing the rule engine could not do is
 * translate a few Japanese words of the product name (or brand), the model is asked for just
 * those words -- a few dozen tokens instead of a full listing. Category, condition, item
 * specifics, description and price all stay rule-based. Answers are validated word by word
 * (anything unusable means no draft, never a guess) and cached per tenant, so the same word
 * is never paid for twice.
 */

/** Gaps a phrase translation alone can close. */
export const TRANSLATION_ONLY_GAPS: ReadonlySet<RuleGap> = new Set<RuleGap>(["untranslated_title", "untranslated_brand"]);

export function isTranslationOnly(gaps: readonly RuleGap[]): boolean {
  return gaps.length > 0 && gaps.every((g) => TRANSLATION_ONLY_GAPS.has(g));
}

/** Stands in for a not-yet-translated phrase: plain ASCII that matches no category rule. */
const PENDING_WORD = "Zzq";

/**
 * Would the rules complete this product once the phrases are translated, judging only by the
 * words already known? The category is matched on the English title, so a phrase that is
 * itself the category word cannot be judged in advance; such a product goes straight to a
 * full AI draft (the pre-V16 path) instead of spending a translation call and then a full
 * call -- two AI counts -- on it. This is the rule analysis only; ai-generate-worker also runs
 * the eBay category step (cached) with withPendingPhrases before paying for a translation.
 */
export function rulesCompleteOnceTranslated(
  source: RuleSourceProduct,
  pending: readonly string[],
  glossary: Readonly<Record<string, string>> = BUILTIN_GLOSSARY,
): boolean {
  return analyzeProduct(source, withPendingPhrases(pending, glossary)).gaps.length === 0;
}

/** The glossary with each not-yet-translated phrase standing in as PENDING_WORD. */
export function withPendingPhrases(
  pending: readonly string[],
  glossary: Readonly<Record<string, string>> = BUILTIN_GLOSSARY,
): Record<string, string> {
  return { ...glossary, ...Object.fromEntries(pending.map((p) => [p, PENDING_WORD])) };
}

/** Worst case for one translation call (system + up to MAX_PHRASES short phrases). */
export const AI_TRANSLATION_CEILING: TokenUsage = { inputTokens: 700, outputTokens: 400 };
export const MAX_TRANSLATION_PHRASES = 12;
const MAX_PHRASE_CHARS = 30;
const MAX_EN_CHARS = 40;

/** Condition and marketing claims must come from the merchant's text, never from translation. */
const FORBIDDEN_EN = /\b(new|brand-?new|unused|mint|used|pre-?owned|vintage|antique|authentic|genuine|rare|free|guaranteed?|warranty|official|limited)\b/i;

export function translationPrompt(phrases: string[]): { system: string; user: string } {
  return {
    system:
      "You translate Japanese product-name words into short English words for an eBay title. " +
      "Translate each phrase literally. Do not add brand names, condition, quality or marketing words. " +
      "Keep proper names in their common English spelling. " +
      'Reply with JSON only: {"translations":{"<phrase>":"<english>", ...}} containing every phrase.',
    user: JSON.stringify({ phrases }),
  };
}

/** Phrases worth sending: distinct, short, at most MAX_TRANSLATION_PHRASES. Null = too many/long. */
export function translationPhrases(untranslated: readonly string[]): string[] | null {
  const distinct = [...new Set(untranslated.map((p) => p.normalize("NFKC").trim()).filter(Boolean))];
  if (distinct.length === 0 || distinct.length > MAX_TRANSLATION_PHRASES) return null;
  if (distinct.some((p) => p.length > MAX_PHRASE_CHARS)) return null;
  return distinct;
}

export type TranslationCheck = { ok: true; translations: Record<string, string> } | { ok: false; reason: string };

/** Every phrase must come back as plain short ASCII with no condition/marketing claim. */
export function validateTranslations(phrases: readonly string[], raw: unknown): TranslationCheck {
  const map = (raw as { translations?: unknown } | null)?.translations;
  if (!map || typeof map !== "object") return { ok: false, reason: "no translations object" };
  const out: Record<string, string> = {};
  for (const phrase of phrases) {
    const en = (map as Record<string, unknown>)[phrase];
    if (typeof en !== "string") return { ok: false, reason: `missing: ${phrase}` };
    const t = en.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 '&.,/+-]*$/.test(t) || t.length > MAX_EN_CHARS) return { ok: false, reason: `unusable: ${phrase}` };
    if (FORBIDDEN_EN.test(t)) return { ok: false, reason: `claim word: ${phrase}` };
    out[phrase] = t;
  }
  return { ok: true, translations: out };
}
