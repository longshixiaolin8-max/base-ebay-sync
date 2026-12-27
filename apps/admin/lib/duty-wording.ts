/**
 * eBay makes sellers in Japan prepay the import duties on most sales to the United States and on
 * small ones to the EU, and tells those buyers they pay nothing extra. English text that puts all duties on the
 * buyer contradicts that on the same page.
 */

/** What to say instead: true for the prepaid countries and for the rest. */
export const DUTY_WORDING =
  "Import duties: where eBay requires sellers in Japan to prepay them (such as the United States), we ship with duties prepaid. For other countries, import duties, taxes, and charges are not included and are the buyer's responsibility.";

const DUTIES = /\b(import (tax|fee|charge)(es|s)?|(?<!heavy[- ])dut(y|ies)|customs|tariffs?|DDU)\b/i;
const ON_BUYER = /\b(buyers?|customers?|recipients?|purchasers?|you|your)\b.*\b(responsib\w*|pay|paid|bear|borne|cover|liable|charged?|account|expense)\b|\b(responsib\w*|paid|borne|covered|account|expense)\b.*\b(buyers?|customers?|recipients?|purchasers?|you)\b|\bnot includ|\bDDU\b/i;
/** Nothing to pay after all, or only said of the countries where it is true. */
const NOT_ON_BUYER = /\b(you|buyers?|customers?)\b( \w+)? (won't|will not|do not|don't|does not|doesn't|are not|aren't|is not|isn't|never)\b|\b(pays?|owes?) nothing\b|\bno (extra|additional|import|customs|duty|duties)\b/i;
const ELSEWHERE = /\b(other countries|elsewhere|outside|except|other than|non-US)\b/i;
const PREPAID = /\b(pre-?paid|pre-?pay\w*|DDP|delivered duty paid|(duties|customs|import fees) (are )?included|includes? .*(duties|customs|import fees)|we (pay|cover) .*(duties|customs|import))\b/i;
const NEGATED = /\b(not|no|never|cannot|unable)\b|n't\b/i;

/** "These charges are the buyer's responsibility.", said right after the duties. */
const THESE = /^\s*(these|those|such|they|all (these|such))\b/i;

const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim() !== "");

/** The sentences that make every buyer pay the duties; none when the text says some are prepaid. */
export function allDutiesOnBuyer(text: string): string[] {
  const sentences = sentencesOf(text.replace(/[’‘]/g, "'"));
  if (sentences.some((s) => PREPAID.test(s) && !NEGATED.test(s))) return [];
  const found: string[] = [];
  let about = false; // the sentence before was one of them
  for (const s of sentences) {
    about = ON_BUYER.test(s) && !NOT_ON_BUYER.test(s) && !ELSEWHERE.test(s) && (DUTIES.test(s) || (about && THESE.test(s)));
    if (about) found.push(s.trim());
  }
  return found;
}

/** The same text with those sentences replaced by one that holds for every country. */
export function withDutyWording(text: string): string {
  let out = text.replace(/[’‘]/g, "'");
  allDutiesOnBuyer(text).forEach((s, i) => {
    out = out.replace(s, () => (i === 0 ? DUTY_WORDING : ""));
  });
  return out.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** The words of an HTML description, each block on its own line. */
export function htmlText(html: string): string {
  return html
    .replace(/<\/?(p|div|br|li|ul|ol|h\d|tr|table)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#0?39;|&apos;|&rsquo;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** The fixed text a listing in this category gets (as the server chooses it). */
export function ebayTemplateFor<T extends { channel: string; ebayCategoryId: string }>(templates: readonly T[], categoryId: string | null): T | undefined {
  const ebay = templates.filter((t) => t.channel === "ebay");
  return ebay.find((t) => t.ebayCategoryId !== "" && t.ebayCategoryId === categoryId) ?? ebay.find((t) => t.ebayCategoryId === "");
}
