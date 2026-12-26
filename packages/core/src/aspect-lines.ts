/**
 * The seller corrected an item specific after the English was written. A description line
 * stating the old value ("<li>Brand: X</li>", as buildDescriptionHtml writes it, or with the
 * name in bold) says the new one, or goes when the value was emptied, so the text and eBay's
 * own field never contradict each other. Any other sentence is left to the seller: see
 * oldValuesInText.
 */
export interface AspectCorrection {
  name: string;
  before: string | null;
  after: string | null;
}

/** What changed for the buyer between two sets of item specifics; blank and missing are the same. */
export function aspectCorrections(
  before: Readonly<Record<string, string | null>>,
  after: Readonly<Record<string, string | null>>,
): AspectCorrection[] {
  const clean = (v: string | null | undefined) => v?.trim() || null;
  return Object.entries(after)
    .map(([name, value]) => ({ name, before: clean(before[name]), after: clean(value) }))
    .filter((c) => c.before !== c.after);
}

export function withCorrectedAspectLines(descriptionHtml: string, corrections: readonly AspectCorrection[]): string {
  let html = descriptionHtml;
  for (const c of corrections) {
    if (!c.before) continue;
    const line = new RegExp(
      `<li>(\\s*(?:<(?:strong|b)>)?\\s*${escapeRegExp(escapeHtml(c.name))}\\s*:\\s*(?:</(?:strong|b)>)?\\s*)${escapeRegExp(escapeHtml(c.before))}\\s*</li>`,
      "gi",
    );
    html = html.replace(line, (_all, label: string) => (c.after ? `<li>${label}${escapeHtml(c.after)}</li>` : ""));
  }
  return html;
}

const SAYS_NOTHING = /^(does not apply|n\/?a|none|no|yes|other|unknown|unbranded|no stone|not specified)$/i;

/** Corrected values the English still names: the seller has to look at those sentences. */
export function oldValuesInText(titleEn: string, descriptionHtml: string, corrections: readonly AspectCorrection[]): string[] {
  const text = `${titleEn}\n${descriptionHtml.replace(/<[^>]*>/g, "\n")}`;
  return corrections
    .filter((c) => c.before && c.before.length >= 3 && !SAYS_NOTHING.test(c.before))
    // "Gold" corrected to "Rose Gold" is not left over in "Rose Gold".
    .filter((c) => {
      const rest = c.after ? text.replace(new RegExp(wholeWords(c.after), "gi"), " ") : text;
      return wholeWords(c.before!).test(rest);
    })
    .map((c) => c.before!);
}

function wholeWords(value: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(escapeHtml(value))}(?![A-Za-z0-9])`, "i");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
