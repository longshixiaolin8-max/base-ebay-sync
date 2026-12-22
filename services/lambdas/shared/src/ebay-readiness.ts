import {
  BUILTIN_GLOSSARY,
  translateJa,
  translationPhrases,
  validateTranslations,
  withPendingPhrases,
  type ItemAspectSpec,
  type RuleGap,
  type RuleListingResult,
  type RuleSourceProduct,
} from "@ai-ec/core";
import { aspectSpecsCacheKey, readTaxonomyCache, writeTaxonomyCache } from "@ai-ec/db";
import type { getDb } from "./db.js";
import { buildRuleDraft, type RuleRunStats, type TaxonomyClient } from "./rule-draft.js";

type Db = ReturnType<typeof getDb>;

/**
 * 出品時点で eBay に必要な情報をそろえる. The listing screen runs the very rules the eBay draft
 * step runs (rule engine, eBay category, eBay's required item specifics, this shop's word
 * translations), before anything is listed. What they cannot settle from the seller's own
 * text is asked there and then -- an English word for a title word, an item specific from
 * eBay's list, or a fix to the title or description -- so a listing that passes is drafted by
 * the rules alone and never waits in 確認待ち. Nothing is guessed and no AI is called here.
 */

/** English for a title word, kept a year per shop: the eBay draft step reads the same entries. */
export const TRANSLATION_CACHE_MAX_AGE_MS = 365 * 86_400_000;
export const translationKey = (tenantId: string, phrase: string) => `tr:v1:${tenantId}:${phrase}`;

export interface EbayAspectQuestion {
  name: string;
  /** Only eBay's own values are accepted. */
  selectionOnly: boolean;
  values: string[];
}

export interface EbayReadiness {
  ok: boolean;
  /** What to change in the title, description or condition, in plain Japanese. */
  fixes: string[];
  /** Title words with no English yet: the seller types each one. */
  words: string[];
  /** eBay's required item specifics still empty, with eBay's choices. */
  aspects: EbayAspectQuestion[];
  /** The eBay category the rules chose, when they got that far. */
  categoryId: string | null;
}

export interface EbayReadinessDeps {
  taxonomy: TaxonomyClient | null;
  learned: (tenantId: string) => Promise<Map<string, { ebayCategoryId: string; label: string }>>;
  stats: RuleRunStats;
}

const TRANSLATION_GAPS: ReadonlySet<RuleGap> = new Set<RuleGap>(["untranslated_title", "untranslated_brand"]);
const CATEGORY_GAPS: ReadonlySet<RuleGap> = new Set<RuleGap>(["no_category_rule", "ambiguous_category", "category_unverified"]);

function untranslatedPhrases(source: RuleSourceProduct): string[] {
  const words = [...translateJa(source.titleJa).untranslated];
  const brand = source.brand?.normalize("NFKC").trim();
  if (brand && !/^[\x20-\x7e]+$/.test(brand)) words.push(...translateJa(brand).untranslated);
  return words;
}

/** The shop's saved English for these words, and the words that have none yet. */
async function knownWords(db: Db, tenantId: string, phrases: readonly string[]): Promise<{ known: Record<string, string>; missing: string[] }> {
  const known: Record<string, string> = {};
  const missing: string[] = [];
  for (const phrase of phrases) {
    const hit = await readTaxonomyCache<string>(db, translationKey(tenantId, phrase), new Date(), TRANSLATION_CACHE_MAX_AGE_MS);
    if (typeof hit === "string") known[phrase] = hit;
    else missing.push(phrase);
  }
  return { known, missing };
}

/** The plain-language fix for each gap the seller settles in the form itself. */
export function fixFor(gap: RuleGap, result: Extract<RuleListingResult, { ok: false }>): string | null {
  switch (gap) {
    case "condition_not_stated":
      return "商品の状態を選んでください。";
    case "ambiguous_condition": {
      const words = [...new Set(result.analysis.condition.evidence.map((w) => w.trim()).filter(Boolean))];
      return `説明文と商品の状態が食い違っています(${words.map((w) => `「${w}」`).join("")})。新品なのに「使用感」と書いてあるなど、どちらかを直してください。`;
    }
    case "no_category_rule":
      return "商品名に、何の商品かが分かる言葉(例: ブレスレット、バングル、リング、Tシャツ)を入れてください。eBay のカテゴリはこの言葉で決まります。";
    case "ambiguous_category":
      return "商品名に商品の種類が2つ以上入っています(例: 「ブレスレット」と「リング」)。売る物の種類を1つにしてください。";
    case "category_unverified":
      return "eBay に合うカテゴリが見つかりませんでした。商品名の種類の言葉を、よくある言い方(例: 腕輪 → ブレスレット)に変えてみてください。";
    case "no_images":
      return "写真を1枚以上入れてください。";
    default:
      return null;
  }
}

/** Would the eBay draft step finish this product with the rules alone, and if not, what to ask. */
export async function checkEbayReadiness(db: Db, tenantId: string, source: RuleSourceProduct, deps: EbayReadinessDeps): Promise<EbayReadiness> {
  const untranslated = untranslatedPhrases(source);
  const phrases = untranslated.length > 0 ? translationPhrases(untranslated) : [];
  const { known, missing } = phrases ? await knownWords(db, tenantId, phrases) : { known: {}, missing: [] };
  const glossary = Object.keys(known).length > 0 ? { ...BUILTIN_GLOSSARY, ...known } : undefined;
  const result = await buildRuleDraft(db, tenantId, source, deps, glossary);
  if (result.ok) return { ok: true, fixes: [], words: [], aspects: [], categoryId: null };

  const fixes: string[] = [];
  let words: string[] = [];
  let aspectSource: Extract<RuleListingResult, { ok: false }> = result;
  const needsWords = result.gaps.some((g) => TRANSLATION_GAPS.has(g));
  if (needsWords) {
    if (phrases === null) {
      fixes.push("商品名に英語にできない言葉が多すぎます。商品名を短く、よく使う言葉で書いてください。");
    } else if (missing.length > 0) {
      words = missing;
      // Look ahead with the words pending, so eBay's item specifics are asked in the same round.
      if (result.gaps.every((g) => TRANSLATION_GAPS.has(g))) {
        const ahead = await buildRuleDraft(db, tenantId, source, deps, withPendingPhrases(missing, glossary ?? BUILTIN_GLOSSARY));
        if (!ahead.ok) aspectSource = ahead;
      }
    } else {
      fixes.push("商品名の一部を英語にできません。商品名をよく使う言葉で書き直してください。");
    }
  }
  for (const gap of result.gaps) {
    // The kind of item is read from the English title: it is judged once the words are in.
    if (words.length > 0 && CATEGORY_GAPS.has(gap)) continue;
    const fix = fixFor(gap, result);
    if (fix) fixes.push(fix);
  }

  const categoryId = aspectSource.categoryId;
  const specs = categoryId ? await readTaxonomyCache<ItemAspectSpec[]>(db, aspectSpecsCacheKey(categoryId)) : undefined;
  const aspects = aspectSource.gaps.includes("missing_required_aspects")
    ? aspectSource.missingAspects.map((name) => {
        const spec = specs?.find((a) => a.name === name);
        return { name, selectionOnly: spec?.selectionOnly ?? false, values: spec?.values ?? [] };
      })
    : [];
  return { ok: false, fixes, words, aspects, categoryId };
}

/** The aspect names eBay requires in this category, from the cache the check filled. */
export async function requiredAspectSpecs(db: Db, categoryId: string | null): Promise<ItemAspectSpec[] | null> {
  if (!categoryId) return null;
  return (await readTaxonomyCache<ItemAspectSpec[]>(db, aspectSpecsCacheKey(categoryId))) ?? null;
}

export type SaveWordsResult = { ok: true; saved: string[] } | { ok: false; errors: string[] };

/**
 * The seller's English for title words, checked like an AI answer would be (plain short
 * English, no condition or sales words) and kept for the shop: the same word is never asked
 * again, and the eBay draft step uses it without calling AI.
 */
export async function saveWordTranslations(db: Db, tenantId: string, asked: readonly string[], input: unknown): Promise<SaveWordsResult> {
  if (input === undefined || input === null) return { ok: true, saved: [] };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["words must be an object"] };
  const given = Object.entries(input as Record<string, unknown>).filter(
    ([phrase, en]) => asked.includes(phrase) && typeof en === "string" && en.trim() !== "",
  );
  if (given.length === 0) return { ok: true, saved: [] };
  const check = validateTranslations(
    given.map(([phrase]) => phrase),
    { translations: Object.fromEntries(given) },
  );
  if (!check.ok) {
    const phrase = check.reason.split(": ").slice(1).join(": ");
    return { ok: false, errors: [`「${phrase}」の英語は、英字・数字だけで短く書いてください(例: Belt Motif)。New や Rare など状態や宣伝の言葉は入れられません。`] };
  }
  for (const [phrase, en] of Object.entries(check.translations)) await writeTaxonomyCache(db, translationKey(tenantId, phrase), en);
  return { ok: true, saved: Object.keys(check.translations) };
}
