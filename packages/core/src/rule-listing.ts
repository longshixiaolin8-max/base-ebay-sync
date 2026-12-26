import { sellerDisclosures } from "./disclosures.js";
import { hallmarkEn, metalFromHallmark, statedHallmark, type StatedHallmark } from "./hallmark.js";
import { KEYWORD_LINES_NOTE, withoutKeywordLines } from "./keyword-lines.js";
import type { AIGeneratedListing, ItemCondition } from "./ai.js";
import { applyStandardAspectFallbacks, findMissingRequiredAspects } from "./ai.js";
import { estimateAspects, fillAspectsFromText, type ItemAspectSpec, mergeMerchantAspects } from "./aspect-fill.js";
import { BUILTIN_GLOSSARY, TITLE_SEPARATORS } from "./listing-glossary.js";
import { categoryFromShop, type ShopCategories } from "./shop-category.js";

/**
 * V14.4 "AI非依存型・自動出品エンジン": builds an eBay listing draft from a BASE product with
 * fixed rules only -- glossary translation, condition phrases, labelled spec lines and a
 * category rule table whose eBay category IDs come from eBay's own Taxonomy API (or from
 * the merchant's own past published listings), never from a number written here.
 *
 * The output has exactly the shape the AI path produces (AIGeneratedListing), so every
 * existing downstream gate applies unchanged: the auto-publish conditions the merchant
 * agreed to, the content-hash consistency gate, price anomaly checks, eBay required aspects
 * and the final safety check.
 *
 * The engine never fills a gap by guessing. Anything it cannot state from the merchant's
 * own text becomes a RuleGap; the caller then asks AI (when the plan's AI allowance and a
 * key are available) or puts the product in the merchant's review queue.
 */
export const RULE_ENGINE_VERSION = "rules-v1";

export interface RuleSourceProduct {
  titleJa: string;
  descriptionJa: string;
  brand: string | null;
  material: string | null;
  sizeLabel: string | null;
  priceJpy: number;
  imageCount: number;
  /** eBay item specifics the merchant entered for this product (aspect name -> value). */
  merchantAspects?: Readonly<Record<string, string>> | null;
  /** The merchant opted in to estimating still-empty required aspects from the BASE text
   *  (auto-publish policy `estimateRequiredAspects`); off = only values the text names. */
  estimateAspects?: boolean;
  /** What an AI read off the photos for those aspects (null: looked, cannot tell). */
  photoAspects?: Readonly<Record<string, string | null>> | null;
  /** The categories the seller put the item in on BASE; read when the name does not say what it is. */
  shopCategories?: ShopCategories | null;
}

/** Game consoles as sellers write them, with the names eBay's Platform list uses. */
const PLATFORMS: readonly [RegExp, string][] = [
  [/\bPS ?5\b|プレステ5|プレイステーション5/i, "Sony PlayStation 5"],
  [/\bPS ?4\b|プレステ4|プレイステーション4/i, "Sony PlayStation 4"],
  [/\bPS ?3\b|プレステ3|プレイステーション3/i, "Sony PlayStation 3"],
  [/\bPS ?2\b|プレステ2|プレイステーション2/i, "Sony PlayStation 2"],
  [/\bPS ?Vita\b/i, "Sony PlayStation Vita"],
  [/\bPSP\b/i, "Sony PSP"],
  [/\bSwitch ?2\b|スイッチ2/i, "Nintendo Switch 2"],
  [/\bSwitch\b(?! ?2)|(?:ニンテンドー|任天堂) ?スイッチ(?!2)/i, "Nintendo Switch"],
  [/\b3DS\b/i, "Nintendo 3DS"],
];

/** eBay's names of the consoles a title names. Only ever matched against eBay's own value list. */
function platformNames(title: string): string {
  return PLATFORMS.filter(([ja]) => ja.test(title.normalize("NFKC"))).map(([, en]) => en).join(" | ");
}

/** The review note naming the item specifics that came from the photos. */
export function photoAspectsNote(aspects: Readonly<Record<string, string>>): string {
  return `Item specifics read from the photos by AI: ${Object.entries(aspects).map(([k, v]) => `${k}=${v}`).join(", ")}.`;
}

/** A description line listing search keywords ("Mexico / Taxco / vintage / ..."), not facts. */
const KEYWORD_LIST_LINE = /(?:[/／|｜].*){3,}/u;

/** English words of the description, line by line, without keyword-list lines. */
export function descriptionWordsForEstimate(descriptionJa: string, glossary: Readonly<Record<string, string>> = BUILTIN_GLOSSARY): string[] {
  return descriptionJa
    .split(/\r?\n/)
    .filter((line) => line.trim() && !KEYWORD_LIST_LINE.test(line))
    .map((line) => translateJa(line, glossary).words.join(" "))
    .filter(Boolean);
}

export type RuleGap =
  | "untranslated_title"
  | "untranslated_brand"
  | "condition_not_stated"
  | "ambiguous_condition"
  | "no_category_rule"
  | "ambiguous_category"
  | "category_unverified"
  | "missing_required_aspects"
  | "no_images";

/** Japanese explanation of each gap, for the merchant's review queue. */
export const RULE_GAP_LABELS: Record<RuleGap, string> = {
  untranslated_title: "商品名に辞書にない語句があり、英訳できません",
  untranslated_brand: "ブランド名を英語表記にできません（BASEのブランド欄を英字にしてください）",
  condition_not_stated: "商品の状態（新品・中古など）が商品説明に書かれていません",
  ambiguous_condition: "商品の状態の記載が矛盾しています（新品と中古の両方など）",
  no_category_rule: "商品の種類（ブレスレット・Tシャツなど）を判定できません。商品名に種類を入れるか、BASE でその商品に「リング」などのカテゴリを付けてください",
  ambiguous_category: "商品名に複数の種類が含まれ、eBayカテゴリを1つに決められません",
  category_unverified: "eBayのカテゴリ候補に該当する種類がありません",
  missing_required_aspects: "eBayカテゴリの必須項目が商品情報から埋まりません",
  no_images: "商品画像がありません",
};

/** Gaps AI can legitimately resolve (translation, judging an unclear item type). The rest
 *  -- an unstated condition, no photos -- are facts only the merchant can supply. */
export const AI_RESOLVABLE_GAPS: ReadonlySet<RuleGap> = new Set<RuleGap>([
  "untranslated_title",
  "untranslated_brand",
  "no_category_rule",
  "ambiguous_category",
  "category_unverified",
  "missing_required_aspects",
]);

// ---------------------------------------------------------------------------------------
// Translation
// ---------------------------------------------------------------------------------------

const JAPANESE = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ]/u;
const ASCII_WORD = /[A-Za-z0-9][A-Za-z0-9.'#%-]*/y;
const ASCII_ALNUM = /[A-Za-z0-9]/;

interface CompiledGlossary {
  byFirstChar: Map<string, Array<[string, string]>>;
}

const compiled = new WeakMap<Readonly<Record<string, string>>, CompiledGlossary>();

function compile(glossary: Readonly<Record<string, string>>): CompiledGlossary {
  const cached = compiled.get(glossary);
  if (cached) return cached;
  const byFirstChar = new Map<string, Array<[string, string]>>();
  for (const [ja, en] of Object.entries(glossary)) {
    const key = ja.normalize("NFKC");
    const first = key[0]!;
    const list = byFirstChar.get(first) ?? [];
    list.push([key, en]);
    byFirstChar.set(first, list);
  }
  for (const list of byFirstChar.values()) list.sort((a, b) => b[0].length - a[0].length);
  const result = { byFirstChar };
  compiled.set(glossary, result);
  return result;
}

export interface Translation {
  /** English words in source order (noise dropped). */
  words: string[];
  /** Japanese runs the glossary does not cover -- non-empty means "not translatable". */
  untranslated: string[];
}

/**
 * Glossary translation: longest-match, left to right. ASCII words (model numbers, "925",
 * "PS4", brand names) pass through. Any Japanese the glossary does not cover is reported,
 * never transliterated or guessed.
 */
export function translateJa(text: string, glossary: Readonly<Record<string, string>> = BUILTIN_GLOSSARY): Translation {
  const s = text.normalize("NFKC");
  const { byFirstChar } = compile(glossary);
  const words: string[] = [];
  const untranslated: string[] = [];
  let pending = "";
  const flush = () => {
    if (pending) untranslated.push(pending);
    pending = "";
  };

  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (TITLE_SEPARATORS.test(ch)) {
      flush();
      i++;
      continue;
    }
    const match = byFirstChar.get(ch)?.find(([ja]) => s.startsWith(ja, i) && asciiBoundaryOk(s, i, ja));
    if (match) {
      flush();
      if (match[1]) words.push(match[1]);
      i += match[0].length;
      continue;
    }
    ASCII_WORD.lastIndex = i;
    const ascii = ASCII_WORD.exec(s);
    if (ascii) {
      flush();
      words.push(ascii[0]);
      i += ascii[0].length;
      continue;
    }
    if (JAPANESE.test(ch)) pending += ch;
    else flush(); // any other symbol acts as a separator
    i++;
  }
  flush();
  return { words: dedupeAdjacent(words), untranslated };
}

/** A glossary key that starts/ends with an ASCII letter or digit must not cut an ASCII word. */
function asciiBoundaryOk(s: string, at: number, key: string): boolean {
  if (ASCII_ALNUM.test(key[0]!) && at > 0 && ASCII_ALNUM.test(s[at - 1]!)) return false;
  const end = at + key.length;
  if (ASCII_ALNUM.test(key[key.length - 1]!) && end < s.length && ASCII_ALNUM.test(s[end]!)) return false;
  return true;
}

function dedupeAdjacent(words: string[]): string[] {
  const out: string[] = [];
  for (const w of words) if (out.length === 0 || out[out.length - 1]!.toLowerCase() !== w.toLowerCase()) out.push(w);
  return out;
}

const TITLE_MAX = 80;

/** Joins words into an eBay title of at most 80 characters, cutting only between words. */
export function buildTitle(words: string[], max = TITLE_MAX): string {
  let title = "";
  for (const w of words) {
    const next = title ? `${title} ${w}` : w;
    if (next.length > max) break;
    title = next;
  }
  return title;
}

// ---------------------------------------------------------------------------------------
// Condition
// ---------------------------------------------------------------------------------------

/** Ordered: a phrase is consumed when it matches, so 新品同様 never also reads as 新品. */
const CONDITION_RULES: Array<{ pattern: RegExp; condition: ItemCondition | null }> = [
  // Negations carry no condition signal.
  { pattern: /(新品|未使用|未開封)(では|じゃ)(ない|ありません|ございません)/gu, condition: null },
  { pattern: /新品同様|未使用に近い|新品に近い/gu, condition: "USED_EXCELLENT" },
  { pattern: /ジャンク|動作未確認|部品取り/gu, condition: "FOR_PARTS_OR_NOT_WORKING" },
  { pattern: /未開封/gu, condition: "NEW" },
  { pattern: /新品/gu, condition: "NEW" },
  { pattern: /未使用|デッドストック/gu, condition: "NEW_OTHER" },
  { pattern: /全体的に状態が悪い|傷や汚れが目立つ|難あり/gu, condition: "USED_ACCEPTABLE" },
  { pattern: /やや傷や汚れあり|傷や汚れあり|使用感があります|使用感あり|使用感/gu, condition: "USED_GOOD" },
  { pattern: /小傷|経年|ヴィンテージ品|ビンテージ品|アンティーク品|中古品/gu, condition: "USED_VERY_GOOD" },
  // 古着 = second-hand clothing: used, grade not stated -> eBay's plain "Used".
  { pattern: /目立った傷や汚れなし|極美品|美品|中古|古着/gu, condition: "USED_EXCELLENT" },
];

const NEW_FAMILY: ReadonlySet<ItemCondition> = new Set<ItemCondition>(["NEW", "NEW_OTHER"]);
/** Worst first: when the merchant's text names several used grades, the listing states the
 *  most cautious one -- describing an item as more worn than claimed misleads no buyer. */
const USED_ORDER: ItemCondition[] = ["FOR_PARTS_OR_NOT_WORKING", "USED_ACCEPTABLE", "USED_GOOD", "USED_VERY_GOOD", "USED_EXCELLENT"];

export type ConditionResult =
  | { condition: ItemCondition; evidence: string[] }
  | { condition: null; gap: "condition_not_stated" | "ambiguous_condition"; evidence: string[] };

export function detectCondition(titleJa: string, descriptionJa: string): ConditionResult {
  let text = `${titleJa}\n${descriptionJa}`.normalize("NFKC");
  const found = new Set<ItemCondition>();
  const evidence: string[] = [];
  for (const rule of CONDITION_RULES) {
    text = text.replace(rule.pattern, (m) => {
      if (rule.condition) {
        found.add(rule.condition);
        evidence.push(m);
      }
      return " ";
    });
  }
  if (found.size === 0) return { condition: null, gap: "condition_not_stated", evidence };
  const news = [...found].filter((c) => NEW_FAMILY.has(c));
  const used = [...found].filter((c) => !NEW_FAMILY.has(c));
  if (news.length > 0 && used.length > 0) return { condition: null, gap: "ambiguous_condition", evidence };
  if (news.length > 0) return { condition: news.includes("NEW_OTHER") ? "NEW_OTHER" : "NEW", evidence };
  return { condition: USED_ORDER.find((c) => used.includes(c))!, evidence };
}

const CONDITION_LABELS: Record<string, string> = {
  NEW: "New",
  NEW_OTHER: "New (other): unused",
  USED_EXCELLENT: "Used",
  USED_VERY_GOOD: "Used - Very Good (minor signs of age)",
  USED_GOOD: "Used - Good (visible signs of use)",
  USED_ACCEPTABLE: "Used - Acceptable (noticeable wear)",
  FOR_PARTS_OR_NOT_WORKING: "For parts or not working",
  // Only chosen by the merchant, never read from the text.
  NEW_WITH_DEFECTS: "New with defects",
  LIKE_NEW: "Like new",
  PRE_OWNED_EXCELLENT: "Pre-owned - Excellent (little to no signs of wear)",
  PRE_OWNED_FAIR: "Pre-owned - Fair (significant signs of wear)",
};

// ---------------------------------------------------------------------------------------
// Spec lines ("素材：シルバー", "サイズ : 全長約21.5cm")
// ---------------------------------------------------------------------------------------

const SPEC_LABELS: Array<{ pattern: RegExp; key: "material" | "size" | "color" | "weight" | "length" }> = [
  { pattern: /^(素材|材質)$/u, key: "material" },
  { pattern: /^(サイズ|寸法)$/u, key: "size" },
  { pattern: /^(カラー|色)$/u, key: "color" },
  { pattern: /^(重さ|重量)$/u, key: "weight" },
  { pattern: /^(全長|長さ)$/u, key: "length" },
];

export interface SpecFacts {
  material: string | null;
  size: string | null;
  color: string | null;
  weight: string | null;
  length: string | null;
}

/** Reads "label : value" lines from the description. A value with any word the glossary
 *  cannot translate is left out (and noted), never guessed. */
export function extractSpecs(descriptionJa: string, glossary: Readonly<Record<string, string>> = BUILTIN_GLOSSARY): { facts: SpecFacts; skipped: string[] } {
  const facts: SpecFacts = { material: null, size: null, color: null, weight: null, length: null };
  const skipped: string[] = [];
  for (const raw of descriptionJa.normalize("NFKC").split(/\r?\n/)) {
    const m = /^[\s・\-*●■◆⚫︎]*([^\s:：]{1,6})\s*[:：]\s*(.+?)\s*$/u.exec(raw);
    if (!m) continue;
    const spec = SPEC_LABELS.find((s) => s.pattern.test(m[1]!));
    if (!spec || facts[spec.key] !== null) continue;
    const t = translateJa(m[2]!, glossary);
    if (t.untranslated.length > 0 || t.words.length === 0) {
      skipped.push(m[1]!);
      continue;
    }
    facts[spec.key] = t.words.join(" ").replace(/approx\. /g, "approx. ");
  }
  return { facts, skipped };
}

// ---------------------------------------------------------------------------------------
// Category rules
// ---------------------------------------------------------------------------------------

/**
 * An item type the engine recognizes from the English title, and how to verify the eBay
 * category for it. The category ID itself always comes from eBay (get_category_suggestions)
 * or from the merchant's own published history: `accept` only checks that eBay's suggestion
 * really is that kind of item before using it.
 */
export interface CategoryRule {
  id: string;
  /** English phrases from the translated title (case-insensitive, whole words). */
  phrases: string[];
  /** eBay category name/path must match this for a suggestion to be accepted. */
  accept: RegExp;
  /** Clothing: the title must say Men's or Women's, and the category path must agree. */
  needsDepartment?: boolean;
  /** Jewelry: Metal / Metal Purity aspects are read from the title when stated. */
  jewelry?: boolean;
}

export const CATEGORY_RULES: readonly CategoryRule[] = [
  { id: "bracelet", phrases: ["bracelet", "bangle"], accept: /bracelet|bangle/i, jewelry: true },
  { id: "ring", phrases: ["ring", "pinky ring"], accept: /\brings?\b/i, jewelry: true },
  { id: "necklace", phrases: ["necklace", "pendant", "choker", "locket"], accept: /necklace|pendant/i, jewelry: true },
  { id: "earrings", phrases: ["earrings", "clip-on earrings", "ear cuff"], accept: /earring/i, jewelry: true },
  { id: "brooch", phrases: ["brooch"], accept: /brooch|\bpins?\b/i, jewelry: true },
  { id: "anklet", phrases: ["anklet"], accept: /anklet/i, jewelry: true },
  { id: "cufflinks", phrases: ["cufflinks"], accept: /cufflink/i, jewelry: true },
  { id: "tie_clip", phrases: ["tie clip"], accept: /tie (clip|bar|tack)/i, jewelry: true },
  { id: "obidome", phrases: ["obidome"], accept: /obi|kimono|japan|asian/i },
  { id: "hairpin", phrases: ["kanzashi hairpin", "hairpin", "hair clip"], accept: /hair/i },
  { id: "pocket_watch", phrases: ["pocket watch"], accept: /pocket watch/i },
  { id: "wristwatch", phrases: ["wristwatch", "watch"], accept: /wristwatch/i },
  { id: "bag", phrases: ["bag", "handbag", "shoulder bag", "tote bag", "backpack", "clutch bag"], accept: /\bbags?\b|backpack|handbag|tote/i },
  { id: "wallet", phrases: ["wallet", "long wallet", "bifold wallet", "coin purse", "clasp purse", "card case", "business card holder", "key case"], accept: /wallet|purse|card|key/i },
  { id: "pouch", phrases: ["pouch"], accept: /pouch|cosmetic bag|makeup bag/i },
  { id: "scarf", phrases: ["scarf", "stole"], accept: /scar(f|ves)|shawl|wrap|stole/i },
  { id: "hat", phrases: ["hat", "cap"], accept: /\bhats?\b|\bcaps?\b/i },
  { id: "belt", phrases: ["belt"], accept: /\bbelts?\b/i },
  { id: "sunglasses", phrases: ["sunglasses"], accept: /sunglass/i },
  { id: "kimono", phrases: ["kimono", "homongi kimono", "furisode kimono", "yukata", "haori"], accept: /kimono|yukata|haori/i },
  { id: "obi", phrases: ["obi", "fukuro obi", "nagoya obi", "hanhaba obi"], accept: /\bobi\b|kimono/i },
  { id: "t_shirt", phrases: ["t-shirt"], accept: /t-shirt|\btops?\b/i, needsDepartment: true },
  { id: "shirt", phrases: ["shirt", "blouse"], accept: /shirt|blouse|\btops?\b/i, needsDepartment: true },
  { id: "sweater", phrases: ["sweater", "cardigan", "knit"], accept: /sweater|cardigan|jumper/i, needsDepartment: true },
  { id: "hoodie", phrases: ["hoodie", "sweatshirt"], accept: /hoodie|sweatshirt/i, needsDepartment: true },
  { id: "outerwear", phrases: ["jacket", "coat"], accept: /coat|jacket/i, needsDepartment: true },
  { id: "dress", phrases: ["dress"], accept: /\bdress(es)?\b/i, needsDepartment: true },
  { id: "skirt", phrases: ["skirt"], accept: /skirt/i, needsDepartment: true },
  { id: "pants", phrases: ["pants", "jeans", "sweatpants"], accept: /pant|jean|trouser/i, needsDepartment: true },
  { id: "teacup", phrases: ["teacup", "sake cup"], accept: /\bcups?\b|teacup/i },
  { id: "tea_bowl", phrases: ["tea bowl", "matcha tea bowl", "bowl"], accept: /bowl|chawan/i },
  { id: "plate", phrases: ["plate", "small plate", "large plate"], accept: /plate|dish/i },
  { id: "vase", phrases: ["vase", "flower vase"], accept: /vase/i },
  { id: "teapot", phrases: ["teapot"], accept: /tea ?pot/i },
  { id: "sake_bottle", phrases: ["sake bottle"], accept: /sake|bottle|decanter|tokkuri/i },
  { id: "chopsticks", phrases: ["chopsticks", "chopstick rest"], accept: /chopstick/i },
  { id: "incense_burner", phrases: ["incense burner"], accept: /incense|censer/i },
  { id: "doll", phrases: ["doll", "kokeshi doll"], accept: /doll|kokeshi/i },
  { id: "figurine", phrases: ["figurine", "maneki-neko"], accept: /figurine|statue|maneki/i },
  { id: "folding_fan", phrases: ["folding fan"], accept: /\bfans?\b/i },
  { id: "textile", phrases: ["tenugui towel", "furoshiki wrapping cloth"], accept: /textile|furoshiki|tenugui|fabric|cloth/i },
  { id: "video_game", phrases: ["video game", "ps5", "ps4", "ps3", "ps vita", "nintendo switch", "3ds"], accept: /video games?\b/i },
];

const METAL_WORDS = ["sterling silver", "pure silver", "silver", "gold", "platinum", "brass", "copper", "titanium", "stainless steel"];

export type Department = "Men" | "Women";

export type CategoryMatch =
  | { ok: true; rule: CategoryRule; department: Department | null; query: string }
  | { ok: false; gap: "no_category_rule" | "ambiguous_category"; candidates: string[] };

function tokensOf(titleEn: string): string[] {
  return titleEn.toLowerCase().split(/\s+/).filter(Boolean);
}

function findPhrase(tokens: string[], used: boolean[], phrase: string): boolean {
  const p = phrase.split(" ");
  for (let i = 0; i + p.length <= tokens.length; i++) {
    let hit = true;
    for (let k = 0; k < p.length; k++) if (used[i + k] || tokens[i + k] !== p[k]) hit = false;
    if (hit) {
      for (let k = 0; k < p.length; k++) used[i + k] = true;
      return true;
    }
  }
  return false;
}

/**
 * Which item type the English title names. Longer phrases claim their words first, so
 * "Pocket Watch" is never also a wristwatch and "Sake Cup" never a plain cup. More than
 * one type ("Ring Necklace") is ambiguous: the engine does not pick one.
 */
export function matchCategory(titleEn: string, rules: readonly CategoryRule[] = CATEGORY_RULES): CategoryMatch {
  const tokens = tokensOf(titleEn);
  const used = tokens.map(() => false);
  const phrases = rules.flatMap((rule) => rule.phrases.map((phrase) => ({ rule, phrase }))).sort((a, b) => b.phrase.split(" ").length - a.phrase.split(" ").length);
  const matched = new Map<string, CategoryRule>();
  for (const { rule, phrase } of phrases) if (findPhrase(tokens, used, phrase)) matched.set(rule.id, rule);
  if (matched.size === 0) return { ok: false, gap: "no_category_rule", candidates: [] };
  if (matched.size > 1) return { ok: false, gap: "ambiguous_category", candidates: [...matched.keys()] };
  const rule = [...matched.values()][0]!;
  const men = tokens.includes("men's");
  const women = tokens.includes("women's");
  const department: Department | null = men === women ? null : men ? "Men" : "Women";
  if (rule.needsDepartment && department === null) return { ok: false, gap: "no_category_rule", candidates: [rule.id] };
  const title = ` ${tokens.join(" ")} `;
  const metal = rule.jewelry ? METAL_WORDS.find((m) => title.includes(` ${m} `)) : undefined;
  const head = rule.phrases.find((p) => title.includes(` ${p} `)) ?? rule.phrases[0]!;
  const query = [department === "Men" ? "men's" : department === "Women" ? "women's" : null, metal, head].filter(Boolean).join(" ");
  return { ok: true, rule, department, query };
}

/** Key under which a merchant's past published category choice is remembered and reused. */
export function categoryKey(match: Extract<CategoryMatch, { ok: true }>): string {
  return `${match.rule.id}|${match.department ?? ""}`;
}

export interface CategorySuggestion {
  ebayCategoryId: string;
  label: string;
  /** Ancestor path from eBay, e.g. "Clothing, Shoes & Accessories > Men > Men's Clothing". */
  path?: string;
}

/** The first eBay suggestion that really is the matched item type (and department). */
export function pickSuggestedCategory(
  match: Extract<CategoryMatch, { ok: true }>,
  suggestions: CategorySuggestion[],
): CategorySuggestion | null {
  for (const s of suggestions) {
    const text = `${s.path ?? ""} > ${s.label}`;
    if (!match.rule.accept.test(s.label) && !match.rule.accept.test(text)) continue;
    if (match.rule.needsDepartment) {
      const women = /\bwomen\b|women's/i.test(text);
      const men = /\bmen\b|men's/i.test(text.replace(/women/gi, ""));
      if (match.department === "Women" ? !women : !men || women) continue;
    }
    return s;
  }
  return null;
}

// ---------------------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------------------

export interface RuleAnalysis {
  titleEn: string | null;
  untranslatedTitle: string[];
  condition: ConditionResult;
  category: CategoryMatch | null;
  /** The kind of item came from the shop's category on BASE, not from the product's name. */
  categoryFromShop: boolean;
  specs: SpecFacts;
  hallmark: StatedHallmark | null;
  /** What the seller disclosed about its state, in English (sellerDisclosures). */
  disclosures: string[];
  /** Item specifics stated by the merchant (BASE fields or labelled description lines). */
  itemSpecifics: Record<string, string | null>;
  confidence: { brand: boolean; material: boolean; size: boolean };
  gaps: RuleGap[];
  notes: string[];
}

function isAscii(s: string): boolean {
  return /^[\x20-\x7e]+$/.test(s);
}

/** Everything the rules can say about a product before the eBay category lookup. */
export function analyzeProduct(source: RuleSourceProduct, glossary: Readonly<Record<string, string>> = BUILTIN_GLOSSARY): RuleAnalysis {
  const gaps: RuleGap[] = [];
  const notes: string[] = [];
  const p = { ...source, descriptionJa: withoutKeywordLines(source.descriptionJa) };
  if (p.descriptionJa !== source.descriptionJa) notes.push(KEYWORD_LINES_NOTE);

  const title = translateJa(p.titleJa, glossary);
  let brandEn: string | null = null;
  if (p.brand && p.brand.trim()) {
    const b = p.brand.normalize("NFKC").trim();
    if (isAscii(b)) brandEn = b;
    else {
      const t = translateJa(b, glossary);
      if (t.untranslated.length === 0 && t.words.length > 0) brandEn = t.words.join(" ");
      else gaps.push("untranslated_brand");
    }
  }
  let titleEn: string | null = null;
  if (title.untranslated.length > 0 || title.words.length === 0) {
    gaps.push("untranslated_title");
    notes.push(`Untranslated title words: ${title.untranslated.join(", ") || "(none)"}`);
  } else {
    // "TIFFANY&Co." in BASE's brand field and "TIFFANY&Co." in the title tokenize differently;
    // compare letters and digits only so the brand is never written twice.
    const alnum = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
    const words = brandEn && !alnum(title.words.join(" ")).includes(alnum(brandEn)) ? [brandEn, ...title.words] : title.words;
    titleEn = buildTitle(words);
  }

  const condition = detectCondition(p.titleJa, p.descriptionJa);
  if (condition.condition === null) gaps.push(condition.gap);

  let category = titleEn ? matchCategory(titleEn) : null;
  const fromShop = titleEn && category && !category.ok && p.shopCategories ? categoryFromShop(titleEn, category, p.shopCategories, glossary) : null;
  if (fromShop) {
    titleEn = fromShop.titleEn;
    category = fromShop.match;
    notes.push(`Item type from the shop's BASE category: ${p.shopCategories!.own.join(", ")}.`);
  }
  if (category && !category.ok) gaps.push(category.gap);

  const { facts: specs, skipped } = extractSpecs(p.descriptionJa, glossary);
  if (skipped.length > 0) notes.push(`Spec lines left out (untranslatable): ${skipped.join(", ")}`);

  const fieldValue = (v: string | null): string | null => {
    if (!v || !v.trim()) return null;
    const n = v.normalize("NFKC").trim();
    if (isAscii(n)) return n;
    const t = translateJa(n, glossary);
    return t.untranslated.length === 0 && t.words.length > 0 ? t.words.join(" ") : null;
  };
  const material = fieldValue(p.material) ?? specs.material;
  const size = fieldValue(p.sizeLabel) ?? specs.size;

  const hallmark = statedHallmark(p.titleJa, p.descriptionJa);
  if (hallmark) notes.push(`Hallmark written as stated on BASE: ${hallmarkEn(hallmark, false)}.`);

  const itemSpecifics: Record<string, string | null> = { Brand: brandEn };
  if (material) itemSpecifics.Material = material;
  if (size) itemSpecifics.Size = size;
  if (specs.color) itemSpecifics.Color = specs.color;
  if (category?.ok && category.department) itemSpecifics.Department = category.department;
  if (category?.ok && category.rule.jewelry) {
    const all = `${p.titleJa}\n${p.descriptionJa}`.normalize("NFKC");
    // 925 / 92.5% silver is the definition of sterling silver, not an inference.
    if (/(silver|シルバー|銀|sv)\s*925|925\s*(silver|シルバー)|92\.5\s*%/iu.test(all)) {
      itemSpecifics.Metal = "Sterling Silver";
      itemSpecifics["Metal Purity"] = "925";
    } else {
      const { metal, purity } = metalFromHallmark(hallmark, all);
      if (metal) itemSpecifics.Metal = metal;
      if (purity) itemSpecifics["Metal Purity"] = purity;
    }
  }

  if (p.imageCount === 0) gaps.push("no_images");

  // The metal stated in the description narrows eBay's suggestion (fine vs fashion jewelry).
  // "Silver 925" in a title is sterling silver: the stated purity, not the generic word, goes to eBay.
  const matched =
    category?.ok && category.rule.jewelry && itemSpecifics.Metal
      ? { ...category, query: `${itemSpecifics.Metal.toLowerCase()} ${METAL_WORDS.reduce((q, m) => q.replace(new RegExp(`(^| )${m}( |$)`), " "), category.query).trim()}` }
      : category;

  return {
    titleEn,
    untranslatedTitle: title.untranslated,
    condition,
    category: matched,
    categoryFromShop: fromShop !== null,
    specs,
    hallmark,
    disclosures: sellerDisclosures(p.titleJa, p.descriptionJa),
    itemSpecifics,
    confidence: { brand: brandEn !== null, material: material !== null, size: size !== null },
    gaps,
    notes,
  };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The description after the merchant chose another condition: the line buildDescriptionHtml
 * wrote says the new one, so the text and eBay's own condition field never contradict each
 * other. Text without that line (AI drafts) or a condition without words is left as it is.
 */
export function withConditionLine(descriptionHtml: string, condition: ItemCondition): string {
  const label = CONDITION_LABELS[condition];
  const written = new Set(Object.values(CONDITION_LABELS));
  if (!label) return descriptionHtml;
  return descriptionHtml.replace(/<li>Condition: ([^<]*)<\/li>/, (line, was: string) => (written.has(was) ? `<li>Condition: ${label}</li>` : line));
}

/** English description from stated facts only, followed by the merchant's own Japanese text. */
export function buildDescriptionHtml(titleEn: string, condition: ItemCondition, a: RuleAnalysis, descriptionJa: string): string {
  const facts: Array<[string, string | null | undefined]> = [
    ["Condition", CONDITION_LABELS[condition] ?? condition],
    ["Brand", a.itemSpecifics.Brand],
    ["Material", a.itemSpecifics.Material],
    ["Metal", a.itemSpecifics.Metal],
    ["Hallmark", a.hallmark && hallmarkEn(a.hallmark, true)],
    ["Color", a.itemSpecifics.Color],
    ["Size", a.itemSpecifics.Size],
    ["Length", a.specs.length],
    ["Weight", a.specs.weight],
    ["Seller's notes", a.disclosures.join(" ")],
  ];
  const items = facts.filter(([, v]) => v).map(([k, v]) => `<li>${k}: ${escapeHtml(v!)}</li>`).join("");
  const original = escapeHtml(withoutKeywordLines(descriptionJa).trim()).replace(/\r?\n/g, "<br>");
  return (
    `<h2>${escapeHtml(titleEn)}</h2>` +
    `<ul>${items}</ul>` +
    `<p>Please check all photos for details.</p>` +
    (original ? `<h3>Original description (Japanese)</h3><p>${original}</p>` : "")
  );
}

export type RuleListingResult =
  {
      /** With estimates on: required aspects the BASE text does not name (the photos might). */
      openAspects?: ItemAspectSpec[];
    } & (
      | { ok: true; listing: AIGeneratedListing; analysis: RuleAnalysis }
      | { ok: false; gaps: RuleGap[]; missingAspects: string[]; analysis: RuleAnalysis; categoryId: string | null }
    );

/** eBay's aspect details for the category and the merchant's own entries for this product. */
export interface RuleAspectInputs {
  specs?: readonly ItemAspectSpec[] | null;
  merchant?: Readonly<Record<string, string>> | null;
}

/**
 * Final step, once the category is known. `requiredAspects` is eBay's live list for that
 * category (null when eBay could not be asked -- the publish worker checks it again anyway).
 */
export function assembleRuleListing(
  p: RuleSourceProduct,
  analysis: RuleAnalysis,
  category: { ebayCategoryId: string; label: string } | null,
  requiredAspects: string[] | null,
  aspectInputs: RuleAspectInputs = {},
): RuleListingResult {
  const gaps = [...analysis.gaps];
  // Only when the lookup actually ran: a product already blocked by another gap is never
  // sent to eBay's category lookup (see the worker), so there is nothing to report about it.
  if (!category && analysis.category?.ok && analysis.gaps.every((g) => g === "no_images")) {
    gaps.push("category_unverified");
  }
  let missingAspects: string[] = [];
  let itemSpecifics = mergeMerchantAspects(analysis.itemSpecifics, aspectInputs.merchant);
  const aspectNotes: string[] = [];
  let openAspects: ItemAspectSpec[] = [];
  const merchantNamed = Object.entries(aspectInputs.merchant ?? {}).filter(([, v]) => v.trim()).map(([k]) => k);
  if (merchantNamed.length > 0) aspectNotes.push(`Item specifics entered by the seller: ${merchantNamed.join(", ")}.`);
  if (category && requiredAspects) {
    if (aspectInputs.specs) {
      // Only the merchant's statements about what the item is: the title (rule translation
      // and any English in it) and the structured fields. Not the description, whose
      // negations and comparisons a word translation would lose.
      const texts = [
        analysis.titleEn ?? "",
        p.titleJa,
        platformNames(`${p.titleJa} ${analysis.titleEn ?? ""}`),
        p.material ?? "",
        p.sizeLabel ?? "",
        ...Object.entries(analysis.itemSpecifics)
          .filter(([k, v]) => k !== "Brand" && v)
          .map(([, v]) => v as string),
      ];
      const fromText = fillAspectsFromText(aspectInputs.specs, itemSpecifics, texts);
      if (Object.keys(fromText).length > 0) {
        itemSpecifics = { ...itemSpecifics, ...fromText };
        aspectNotes.push(`Item specifics from eBay's value list named in the title: ${Object.entries(fromText).map(([k, v]) => `${k}=${v}`).join(", ")}.`);
      }
      if (p.estimateAspects) {
        const { estimated, fromPhotos, open } = estimateAspects(
          aspectInputs.specs,
          itemSpecifics,
          { primary: texts, secondary: descriptionWordsForEstimate(p.descriptionJa) },
          p.photoAspects ?? null,
        );
        openAspects = open;
        if (Object.keys(fromPhotos).length > 0) {
          itemSpecifics = { ...itemSpecifics, ...fromPhotos };
          aspectNotes.push(photoAspectsNote(fromPhotos));
        }
        if (Object.keys(estimated).length > 0) {
          itemSpecifics = { ...itemSpecifics, ...estimated };
          aspectNotes.push(`Item specifics estimated from the BASE text (seller opted in): ${Object.entries(estimated).map(([k, v]) => `${k}=${v}`).join(", ")}.`);
        }
      }
    }
    itemSpecifics = applyStandardAspectFallbacks(itemSpecifics, requiredAspects);
    missingAspects = findMissingRequiredAspects(itemSpecifics, requiredAspects);
    if (missingAspects.length > 0) gaps.push("missing_required_aspects");
  }
  const condition = analysis.condition.condition;
  if (gaps.length > 0 || !category || !analysis.titleEn || !condition) {
    return { ok: false, openAspects, gaps: [...new Set(gaps)], missingAspects, analysis, categoryId: category?.ebayCategoryId ?? null };
  }
  const listing: AIGeneratedListing = {
    titleEn: analysis.titleEn,
    descriptionHtmlEn: buildDescriptionHtml(analysis.titleEn, condition, { ...analysis, itemSpecifics }, p.descriptionJa),
    categoryCandidates: [category],
    itemSpecifics,
    seoKeywords: [],
    // No price of its own: the publish worker's rule-based pricing (live FX, shipping,
    // target margin -- computeDynamicPrice) sets it, exactly as for an AI draft without one.
    suggestedPriceUsd: null,
    condition,
    confidenceFlags: {
      brand: analysis.confidence.brand ? "confirmed" : "unknown",
      material: analysis.confidence.material ? "confirmed" : "unknown",
      size: analysis.confidence.size ? "confirmed" : "unknown",
      // Never confirmed by software, rules or AI alike (see packages/ai guardrail.ts).
      authenticity: "uncertain",
      condition: "confirmed",
    },
    needsHumanReview: true,
    reviewNotes: [
      `Generated by ${RULE_ENGINE_VERSION} (no AI). Condition from: ${analysis.condition.evidence.join(", ")}.`,
      ...analysis.notes,
      ...aspectNotes,
    ],
  };
  return { ok: true, openAspects, listing, analysis };
}
