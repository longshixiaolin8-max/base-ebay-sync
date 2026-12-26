const FROM_TEXT = /^Item specifics estimated from the BASE text \(seller opted in\): (.*)\.$/;
const FROM_PHOTOS = /^Item specifics read from the photos by AI: (.*)\.$/;

export interface GuessedAspect {
  name: string;
  value: string;
  /** Read by AI from the photos, rather than chosen by rules from the BASE text. */
  photo?: true;
}

/**
 * The item specifics nobody stated (core's rule-listing writes them into the draft's notes)
 * that still hold that value. Once the seller changes one, it is theirs.
 */
export function guessedAspects(reviewNotes: readonly string[], current: Readonly<Record<string, string | null>>): GuessedAspect[] {
  const listed = (pattern: RegExp) => {
    const list = reviewNotes.map((n) => pattern.exec(n)?.[1]).find(Boolean);
    return (list ?? "")
      .split(/, (?=[^=,]+=)/)
      .map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1) }))
      .filter((g) => g.name && g.value && current[g.name] === g.value);
  };
  return [...listed(FROM_TEXT), ...listed(FROM_PHOTOS).map((g) => ({ ...g, photo: true as const }))];
}

/** The value as shown: eBay's "Unknown" is an honest answer, not a guess to be checked. */
export function guessWords(g: GuessedAspect): string {
  if (/^unknown$/i.test(g.value)) return "Unknown（不明）";
  return g.photo ? `${g.value}（AI が写真から読み取り）` : g.value;
}
