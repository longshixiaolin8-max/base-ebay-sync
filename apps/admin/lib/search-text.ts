/** packages/core/src/search-text.ts, which a page cannot import; the test compares them. */
function fold(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

/** Whether every word typed is in one of the texts, whatever the width, capitals or kana. */
export function matchesTyped(texts: string[], typed: string): boolean {
  const folded = texts.map(fold);
  return fold(typed)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => folded.some((t) => t.includes(w)));
}
