/**
 * Lines of a BASE description that only list search words ("Mexico / Taxco / ホピ / ナバホ /
 * 天然石 / ..." or "#古着 #ヴィンテージ #指輪"). They help shoppers find the shop on BASE, but
 * say nothing about the item, and eBay allows only words that refer to the item for sale
 * (Search manipulation policy). So they never reach eBay and no fact is read from them.
 */
const LABELLED = /^[\s・\-*●■◆⚫︎]*[^\s:：]{0,6}(?:キーワード|検索ワード|関連ワード|検索用|ハッシュタグ|keywords?|hashtags?)\s*[:：]/iu;
const HASHTAGS_ONLY = /^\s*(?:[#＃][^\s#＃]+[\s、,]*){3,}$/u;
/** "タグ : 付き" is a fact about clothes, so a bare "tag" label is not one of these. Fewer words separated by slashes may be real choices ("S / M / L / XL"). */
const MIN_LISTED_WORDS = 8;

export function isKeywordLine(line: string): boolean {
  if (LABELLED.test(line) || HASHTAGS_ONLY.test(line)) return true;
  // A sentence, a labelled fact ("サイズ : S / M / ...") or a URL is not a list of search words.
  if (/[。:：]/u.test(line)) return false;
  const words = line.split(/[/／|｜]/u).map((w) => w.trim()).filter(Boolean);
  return words.length >= MIN_LISTED_WORDS && words.every((w) => w.length <= 25);
}

/** Written on the draft when something was left out (the screens show it in Japanese). */
export const KEYWORD_LINES_NOTE = "Search-word lines left out (not about the item).";

/** The description without its search-word lines, as the source of facts for eBay. */
export function withoutKeywordLines(descriptionJa: string): string {
  const lines = descriptionJa.split(/\r?\n/);
  const kept = lines.filter((l) => !isKeywordLine(l));
  return kept.length === lines.length ? descriptionJa : kept.join("\n").trimEnd();
}

const ORIGINAL_SECTION = /(<h3>Original description \(Japanese\)<\/h3><p>)([\s\S]*?)(<\/p>)/;

/**
 * An English description made before search words were left out: drops them from the shop's
 * Japanese text at its end (see buildDescriptionHtml), and nothing else.
 */
export function withoutKeywordLinesHtml(descriptionHtml: string): string {
  return descriptionHtml.replace(ORIGINAL_SECTION, (section, open: string, text: string, close: string) => {
    const lines = text.split(/<br\s*\/?>/i);
    const kept = lines.filter((l) => !isKeywordLine(l));
    if (kept.length === lines.length) return section;
    while (kept.length > 0 && !kept[kept.length - 1]!.trim()) kept.pop();
    return kept.length > 0 ? `${open}${kept.join("<br>")}${close}` : "";
  });
}
