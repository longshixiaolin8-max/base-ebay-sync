import { BUILTIN_GLOSSARY } from "./listing-glossary.js";
import { buildTitle, CATEGORY_RULES, type CategoryMatch, type CategoryRule, type Department, matchCategory, translateJa } from "./rule-listing.js";

/**
 * The shop's own categories on BASE for one item (GET /1/item_categories/detail and
 * /1/categories, scope read_items). `own` are the most specific ones the seller put the item
 * in, `above` the ones they sit under (レディース > リング: own リング, above レディース).
 */
export interface ShopCategories {
  own: readonly string[];
  above: readonly string[];
}

const SEPARATOR = /[\/・,、&+|]|\sand\s/i;
/** English a shop writes in another form than the category rules' words. */
const ALIASES: Readonly<Record<string, string>> = { pierce: "earrings", pierces: "earrings", earring: "earrings", tee: "t-shirt", tees: "t-shirt" };

/** The category rules' own item words. A category named after a console also holds consoles and controllers, so those are left out. */
function itemWords(): Map<string, CategoryRule> {
  const map = new Map<string, CategoryRule>();
  for (const rule of CATEGORY_RULES) for (const p of rule.phrases) if (rule.id !== "video_game" || p === "video game") map.set(p, rule);
  return map;
}

/** "Rings", "PIERCE" -> the form the category rules use, when they know the word. */
function knownForm(word: string, known: ReadonlyMap<string, unknown>): string {
  const w = ALIASES[word] ?? word;
  return [w, w.replace(/s$/, ""), w.replace(/es$/, "")].find((x) => known.has(x)) ?? w;
}

type Reading = { kind: "type"; rule: CategoryRule; phrase: string } | { kind: "none" } | { kind: "unclear" };

/**
 * What kind of item one part of a category name says. The item word must come last, as it does
 * in Japanese: 天然石ブレスレット is a bracelet, but バッグチャーム is no bag and 指輪以外 no ring.
 */
function readPart(part: string, glossary: Readonly<Record<string, string>>, phrases: ReadonlyMap<string, CategoryRule>): Reading {
  const { words, untranslated } = translateJa(part, glossary);
  const tokens = words.join(" ").toLowerCase().split(/\s+/).filter(Boolean);
  const hits: Array<{ rule: CategoryRule; phrase: string; last: boolean }> = [];
  for (let i = 0; i < tokens.length; ) {
    let n = Math.min(3, tokens.length - i);
    let phrase = "";
    for (; n > 0 && !phrases.has((phrase = knownForm(tokens.slice(i, i + n).join(" "), phrases))); n--);
    if (n > 0) hits.push({ rule: phrases.get(phrase)!, phrase, last: i + n === tokens.length });
    i += Math.max(n, 1);
  }
  if (hits.length === 0) return { kind: "none" };
  const hit = hits[hits.length - 1]!;
  // リングピアス, 時計ベルト: two kinds of item in one word.
  if (untranslated.length > 0 || !hit.last || hits.some((h) => h.rule !== hit.rule)) return { kind: "unclear" };
  return { kind: "type", rule: hit.rule, phrase: hit.phrase };
}

/** The one kind of item the seller's most specific categories name, or null. */
function shopItemType(shop: ShopCategories, glossary: Readonly<Record<string, string>>): { rule: CategoryRule; phrase: string } | null {
  const phrases = itemWords();
  const found = new Map<string, { rule: CategoryRule; phrase: string }>();
  for (const name of shop.own) {
    for (const part of name.normalize("NFKC").split(SEPARATOR)) {
      const r = readPart(part, glossary, phrases);
      if (r.kind === "unclear") return null;
      if (r.kind !== "type") continue;
      const other = found.get(r.rule.id);
      // 財布/カードケース share an eBay category but are not the same thing, and the word goes in
      // the title. For jewelry the rule's first word covers the others (necklace: pendant).
      if (other && other.phrase !== r.phrase && !r.rule.jewelry) return null;
      found.set(r.rule.id, { rule: r.rule, phrase: other && other.phrase !== r.phrase ? r.rule.phrases[0]! : r.phrase });
    }
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/** Men or Women when the item's categories name just one of them. */
function shopDepartment(shop: ShopCategories, glossary: Readonly<Record<string, string>>): Department | null {
  const said = new Set<Department>();
  for (const name of [...shop.own, ...shop.above]) {
    const { words, untranslated } = translateJa(name, glossary);
    const tokens = words.join(" ").toLowerCase().split(/\s+/);
    const men = tokens.some((t) => /^men(?:'?s)?$/.test(t));
    const women = tokens.some((t) => /^(?:women|ladies)(?:'?s)?$/.test(t));
    if (!men && !women) continue;
    if (untranslated.length > 0) return null; // メンズライク, レディース以外
    if (men) said.add("Men");
    if (women) said.add("Women");
  }
  return said.size === 1 ? [...said][0]! : null;
}

const capitalized = (phrase: string) => phrase.replace(/(^|[\s-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());

/**
 * The item type of a product whose name does not say it ("十字架 シルバー925"), read from the
 * category the seller put it in on BASE ("リング"). Null unless that settles it. The English
 * title gets the words it lacked, so a buyer reads what the item is.
 */
export function categoryFromShop(
  titleEn: string,
  failed: Extract<CategoryMatch, { ok: false }>,
  shop: ShopCategories,
  glossary: Readonly<Record<string, string>> = BUILTIN_GLOSSARY,
): { titleEn: string; match: Extract<CategoryMatch, { ok: true }> } | null {
  const type = shopItemType(shop, glossary);
  const department = shopDepartment(shop, glossary);
  const tokens = titleEn.toLowerCase().split(/\s+/);
  const named = tokens.includes("men's") || tokens.includes("women's");

  if (failed.gap === "ambiguous_category") {
    // "リング ネックレス": the category says which of the two it is.
    if (!type || !failed.candidates.includes(type.rule.id)) return null;
    const said = tokens.filter((t) => t === "men's" || t === "women's");
    const match = matchCategory([...(named ? said : type.rule.needsDepartment && department ? [`${department}'s`] : []), type.phrase].join(" "));
    return match.ok ? { titleEn, match } : null;
  }

  // Either the name lacks the kind of item, or only whether it is for men or women.
  const lacksType = failed.candidates.length === 0;
  const ruleId = lacksType ? type?.rule.id : failed.candidates[0];
  if (!ruleId || (type && type.rule.id !== ruleId)) return null;
  const before = !named && department && CATEGORY_RULES.find((r) => r.id === ruleId)?.needsDepartment ? `${department}'s ` : "";
  const after = lacksType && type ? ` ${capitalized(type.phrase)}` : "";
  const full = `${before}${buildTitle(titleEn.split(" "), 80 - before.length - after.length)}${after}`;
  const match = matchCategory(full);
  return match.ok && match.rule.id === ruleId ? { titleEn: full, match } : null;
}
