/**
 * How a seller's search is compared with a name or number (decision 170): the width of letters,
 * capitals, and hiragana or katakana do not matter. apps/admin/lib/search-text.ts is the same for
 * a list the browser already holds, and packages/db/src/search.ts for one the database searches.
 */
export function foldForSearch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

/** The words of a search, already folded; all of them have to be found, in any order. */
export function searchWords(typed: string | undefined): string[] {
  return [...new Set(foldForSearch(typed ?? "").split(/\s+/).filter(Boolean))].slice(0, 10);
}

/** Whether every word is in one of the texts. No words: everything matches. */
export function matchesSearch(texts: Array<string | null | undefined>, words: string[]): boolean {
  const folded = texts.map((t) => foldForSearch(t ?? ""));
  return words.every((w) => folded.some((t) => t.includes(w)));
}
