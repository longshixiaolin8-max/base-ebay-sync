const NOTE = /^Item specifics estimated from the BASE text \(seller opted in\): (.*)\.$/;

/**
 * The item specifics filled by an estimate (core's rule-listing writes them into the draft's
 * notes) that still hold the estimated value. Once the seller changes one, it is theirs.
 */
export function guessedAspects(reviewNotes: readonly string[], current: Readonly<Record<string, string | null>>): { name: string; value: string }[] {
  const list = reviewNotes.map((n) => NOTE.exec(n)?.[1]).find(Boolean);
  if (!list) return [];
  return list
    .split(/, (?=[^=,]+=)/)
    .map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1) }))
    .filter((g) => g.name && g.value && current[g.name] === g.value);
}
