/**
 * Required eBay item specifics ("aspects") without guessing.
 *
 * eBay publishes, per category, which aspects are required, whether the value must come from
 * its list (SELECTION_ONLY) and the list itself. A required aspect the rules did not fill is
 * filled here only when the merchant's own text names one of eBay's listed values -- the
 * same word, not a likely one. Anything else waits for the merchant, who can enter it on the
 * review screen (merchant aspects, kept per product and applied to every later draft).
 */

/** One aspect of an eBay category (Taxonomy API getItemAspectsForCategory). */
export interface ItemAspectSpec {
  name: string;
  required: boolean;
  /** SELECTION_ONLY: the value must be one of `values`. Otherwise `values` are suggestions. */
  selectionOnly: boolean;
  /** MULTI: eBay accepts several values (this platform sends one). */
  multi: boolean;
  values: string[];
}

/** Values a seller "states" only by not stating anything: never matched from text. */
const PLACEHOLDER_VALUE = /^(other|others|does not apply|not applicable|n\/a|na|none|unknown|see description|unbranded|no|yes|not specified)$/i;

/** eBay's limits for one aspect value and name. */
export const MAX_ASPECT_VALUE_CHARS = 65;
export const MAX_ASPECT_NAME_CHARS = 65;
export const MAX_MERCHANT_ASPECTS = 30;

/** Light stemming so "beads"/"beaded" or "stones" meet "Beaded"/"Stone"; nothing more. */
function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(ches|shes|sses|xes)$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  return w;
}

function tokens(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(stem);
}

function containsSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * Values for required aspects still empty in `itemSpecifics`, taken from eBay's list when
 * the merchant's text (already in English: the rule translation of the title and
 * description, plus any English the merchant wrote) names exactly one of them. When several
 * listed values are named, the longest wins only if every other one is part of it
 * ("Sterling Silver" over "Silver"); otherwise the aspect stays empty.
 */
export function fillAspectsFromText(
  specs: readonly ItemAspectSpec[],
  itemSpecifics: Readonly<Record<string, string | null>>,
  texts: readonly string[],
): Record<string, string> {
  const words = tokens(texts.join(" "));
  const filled: Record<string, string> = {};
  for (const spec of specs) {
    if (!spec.required || itemSpecifics[spec.name]) continue;
    const named = spec.values
      .filter((v) => v.length >= 3 && !PLACEHOLDER_VALUE.test(v.trim()))
      .map((v) => ({ value: v, seq: tokens(v) }))
      .filter((c) => containsSequence(words, c.seq));
    if (named.length === 0) continue;
    const longest = named.reduce((a, b) => (b.seq.length > a.seq.length ? b : a));
    const allInside = named.every((c) => c === longest || containsSequence(longest.seq, c.seq));
    // Two different values with the same words ("Bead" and "Beads") are one statement.
    const distinct = new Set(named.map((c) => c.seq.join(" ")));
    if (allInside || distinct.size === 1) filled[spec.name] = longest.value;
  }
  return filled;
}

/** Values that say "this item has none" ("No Stone", "None", "Does Not Apply"). */
const ABSENT_VALUE = /^(no\s+\S.*|none|not applicable|does not apply)$/i;
/** Words too common to count as naming a value on their own. */
const WEAK_WORDS = new Set(["and", "with", "the", "for", "of", "in", "on", "style", "type", "other", "mixed", "multi"]);

export interface AspectEstimateTexts {
  /** What the item is: the title (translated and original) and the structured fields. */
  primary: readonly string[];
  /** The translated description, without keyword-list lines. Weaker evidence. */
  secondary: readonly string[];
}

/**
 * Opt-in estimate (the merchant chose "fill from the BASE information"): for each required
 * aspect still empty, the eBay value the BASE text names in full. One named in the title
 * beats one named in the description; ties go to eBay's own order.
 *
 * A value sharing only a word with the text is never used: "a black accent" is not "Black
 * Opal", and "a cross charm" is not the brand "Adorable Charms". It does mean the text says
 * something about the matter: eBay's own "Unknown" is used where its list has one, and
 * otherwise the aspect stays empty for the merchant to answer. Only
 * when not even a word is shared is the list's "none" value ("No Stone") used, and free-text
 * aspects get "Does Not Apply". A brand is never estimated. Rules only, no AI.
 */
export function estimateAspectsFromText(
  specs: readonly ItemAspectSpec[],
  itemSpecifics: Readonly<Record<string, string | null>>,
  texts: AspectEstimateTexts,
): Record<string, string> {
  return estimateAspects(specs, itemSpecifics, texts).estimated;
}

export interface AspectEstimate {
  /** From the BASE text, or "none" / "Unknown" when it does not say. */
  estimated: Record<string, string>;
  /** From the photos. */
  fromPhotos: Record<string, string>;
  /** Required aspects the BASE text does not name: what looking at the photos could answer. */
  open: ItemAspectSpec[];
}

/**
 * The estimate, with what an AI read off the photos where there is such a reading: a value,
 * or null for "looked, cannot tell". What the BASE text names always wins over a photo, and
 * "cannot tell" is eBay's "Unknown" rather than "none".
 */
export function estimateAspects(
  specs: readonly ItemAspectSpec[],
  itemSpecifics: Readonly<Record<string, string | null>>,
  texts: AspectEstimateTexts,
  photo: Readonly<Record<string, string | null>> | null = null,
): AspectEstimate {
  const fromPhotos: Record<string, string> = {};
  const open: ItemAspectSpec[] = [];
  const primary = tokens(texts.primary.join(" "));
  const secondary = tokens(texts.secondary.join(" "));
  const primarySet = new Set(primary);
  const secondarySet = new Set(secondary);
  const estimated: Record<string, string> = {};
  for (const spec of specs) {
    if (!spec.required || itemSpecifics[spec.name] || spec.name.toLowerCase() === "brand") continue;
    let hinted = false;
    let best: { value: string; score: number } | null = null;
    for (const value of spec.values) {
      if (value.length < 3 || PLACEHOLDER_VALUE.test(value.trim()) || ABSENT_VALUE.test(value.trim())) continue;
      const seq = tokens(value);
      if (seq.length === 0) continue;
      let score = 0;
      if (containsSequence(primary, seq)) score = 100 + seq.length;
      else if (containsSequence(secondary, seq)) score = 20 + seq.length;
      else {
        const strong = seq.filter((w) => w.length >= 4 && !WEAK_WORDS.has(w));
        hinted ||= strong.some((w) => primarySet.has(w) || secondarySet.has(w));
      }
      if (score > 0 && (!best || score > best.score)) best = { value, score };
    }
    if (best) {
      estimated[spec.name] = best.value;
      continue;
    }
    open.push(spec);
    const seen = photo?.[spec.name];
    if (seen) {
      fromPhotos[spec.name] = seen;
      continue;
    }
    const unknown = spec.values.find((v) => /^unknown$/i.test(v.trim()));
    if (hinted || (seen === null && unknown)) {
      if (unknown) estimated[spec.name] = unknown;
      continue;
    }
    const absent = spec.values.find((v) => ABSENT_VALUE.test(v.trim()));
    if (absent) estimated[spec.name] = absent;
    else if (unknown) estimated[spec.name] = unknown;
    else if (!spec.selectionOnly) estimated[spec.name] = "Does Not Apply";
  }
  return { estimated, fromPhotos, open };
}

/** Merchant-entered values win over anything derived; empty values are ignored. */
export function mergeMerchantAspects(
  itemSpecifics: Readonly<Record<string, string | null>>,
  merchant: Readonly<Record<string, string>> | null | undefined,
): Record<string, string | null> {
  const out: Record<string, string | null> = { ...itemSpecifics };
  for (const [name, value] of Object.entries(merchant ?? {})) if (value.trim()) out[name] = value.trim();
  return out;
}

export type MerchantAspectsCheck =
  | { ok: true; aspects: Record<string, string> }
  | { ok: false; errors: string[] };

/**
 * The merchant's input for one product. Names and values within eBay's limits; for a
 * selection-only aspect of the product's category, a value from eBay's list (matched case
 * insensitively and stored in eBay's spelling). An empty value removes the aspect.
 */
export function validateMerchantAspects(input: unknown, specs: readonly ItemAspectSpec[] | null): MerchantAspectsCheck {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["aspects must be an object"] };
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_MERCHANT_ASPECTS) return { ok: false, errors: [`at most ${MAX_MERCHANT_ASPECTS} aspects`] };
  const bySpec = new Map((specs ?? []).map((s) => [s.name.toLowerCase(), s]));
  const errors: string[] = [];
  const aspects: Record<string, string> = {};
  for (const [rawName, rawValue] of entries) {
    const name = rawName.normalize("NFKC").trim();
    if (!name || name.length > MAX_ASPECT_NAME_CHARS) {
      errors.push(`invalid aspect name: ${rawName.slice(0, 40)}`);
      continue;
    }
    if (typeof rawValue !== "string") {
      errors.push(`${name}: value must be text`);
      continue;
    }
    const value = rawValue.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (value.length > MAX_ASPECT_VALUE_CHARS) {
      errors.push(`${name}: at most ${MAX_ASPECT_VALUE_CHARS} characters`);
      continue;
    }
    const spec = bySpec.get(name.toLowerCase());
    const key = spec?.name ?? name;
    if (!value) {
      aspects[key] = "";
      continue;
    }
    if (spec?.selectionOnly && spec.values.length > 0) {
      const listed = spec.values.find((v) => v.toLowerCase() === value.toLowerCase());
      if (!listed) {
        errors.push(`${key}: choose one of eBay's values`);
        continue;
      }
      aspects[key] = listed;
    } else {
      aspects[key] = value;
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, aspects };
}
