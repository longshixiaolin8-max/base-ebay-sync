import { withoutKeywordLines } from "./keyword-lines.js";
import { BUILTIN_GLOSSARY } from "./listing-glossary.js";
import { translateJa } from "./rule-listing.js";

/** Words both an item's name and any other item's text can hold: sharing or missing one proves nothing. */
const GENERIC = new Set(
  ("new used unused sealed rare handmade vintage antique retro showa one of a kind the and for with from size free cm mm kg color colour " +
    "note item shop store online instagram twitter line http https www com html japan made")
    .split(" "),
);
/** English that describes any item, so it never names one: headings, places, what the dictionary itself writes ("silver"). */
const DESCRIBING = new Set([
  ...GENERIC,
  ...("condition brand material weight length width height detail details description comment about shipping price sterling plated hallmark stamp stamped marking " +
    "mexico italy france germany england spain usa america american china korea india thailand taxco tokyo kyoto osaka europe asia " +
    "pattern design style type total approx medium large small measurements unisex mens womens ladies kids").split(" "),
  ...Object.values(BUILTIN_GLOSSARY).flatMap((en) => en.toLowerCase().split(/[^a-z0-9]+/)),
]);
const NOT_TEXT = /<[^>]*>|https?:\/\/\S+|\S+@\S+/giu;

interface Named {
  /** English of the known words ("リング" and "指輪" are both "ring") and Latin words as written. */
  words: Set<string>;
  /** Japanese the dictionary does not know, where names of products and makers end up. */
  unknown: string[];
}

function named(text: string): Named {
  const { words, untranslated } = translateJa(text);
  const parts = words.flatMap((w) => w.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !GENERIC.has(w));
  return { words: new Set(parts), unknown: untranslated };
}

/** Three characters in a row, or two kanji: enough to say the description speaks of the same thing. */
function sharesPart(phrase: string, text: string): boolean {
  for (let i = 0; i + 2 <= phrase.length; i++) {
    const two = phrase.slice(i, i + 2);
    if (/^\p{Script=Han}{2}$/u.test(two) && text.includes(two)) return true;
    if (i + 3 <= phrase.length && text.includes(phrase.slice(i, i + 3))) return true;
  }
  return false;
}

/**
 * Names the description gives when it seems to be about another product than the title: not one
 * word of the title is in it, and it names something of its own (title "ストリートファイター",
 * description "SEKIRO ps4"). Empty when they agree or when nothing can be told.
 *
 * A hint for the seller to look at, never a refusal: the same thing can be written two ways
 * ("Nike" and "ナイキ") that no dictionary here connects.
 */
export function otherProductNames(title: string, descriptionJa: string): string[] {
  const description = withoutKeywordLines(descriptionJa).replace(NOT_TEXT, " ").normalize("NFKC");
  const t = named(title.replace(NOT_TEXT, " "));
  const d = named(description);
  if (t.words.size === 0 && t.unknown.length === 0) return [];
  if ([...t.words].some((w) => d.words.has(w))) return [];
  if (t.unknown.some((p) => sharesPart(p, description))) return [];

  const latin = (description.match(/[A-Za-z][A-Za-z0-9'-]{3,}/g) ?? []).filter((w) => !DESCRIBING.has(w.toLowerCase()));
  const katakana = d.unknown.flatMap((p) => p.match(/[ァ-ヴー]{4,}/gu) ?? []);
  return [...new Set([...latin, ...katakana])].slice(0, 3);
}

/**
 * Sure enough to keep auto-publish from listing it unseen: the title is nothing but a name, so
 * the description alone says what the item is, and it names something else. A title that says
 * what kind of thing it is ("花柄ワンピース") is not held for a maker named only in the
 * description ("ZARA Lサイズ").
 */
export function describesAnotherProduct(title: string, descriptionJa: string): boolean {
  return translateJa(title.replace(NOT_TEXT, " ")).words.length === 0 && otherProductNames(title, descriptionJa).length > 0;
}
