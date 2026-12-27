import { ebayConditionLabel } from "../../lib/ai-draft-copy";
import { aspectWord } from "../../lib/aspect-label";

export interface DetailChange {
  label: string;
  before: string;
  after: string;
}

/** What sending would change on eBay, for the seller to read before the second press. */
export function detailChanges(
  before: Readonly<Record<string, string | null>>,
  edits: Readonly<Record<string, string>>,
  conditionNow: string,
  condition: string,
): DetailChange[] {
  const words = (v: string | null | undefined) => v?.trim() || "空欄";
  const changes = Object.entries(edits)
    .map(([name, value]) => ({ label: aspectWord(name), before: words(before[name]), after: words(value) }))
    .filter((c) => c.before !== c.after);
  if (condition !== conditionNow) changes.push({ label: "商品の状態", before: ebayConditionLabel(conditionNow), after: ebayConditionLabel(condition) });
  return changes;
}

/** The parts of a refusal the screen can act on: details to fill in, conditions to choose from. */
export function refusalParts(message: string): { missing: string[]; allowed: string[] } {
  const words = (v: unknown) => (Array.isArray(v) ? v.filter((w): w is string => typeof w === "string") : []);
  try {
    const body = JSON.parse(message) as { missing?: unknown; allowed?: unknown } | null;
    return { missing: words(body?.missing), allowed: words(body?.allowed) };
  } catch {
    return { missing: [], allowed: [] };
  }
}
