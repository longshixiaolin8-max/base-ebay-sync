/**
 * Whether eBay takes the item's condition in the listing's category (decision 114). Asked
 * before the merchant approves and again before publishing; eBay's answer for a category is
 * shared by every shop and kept with the other category answers.
 */
import type { EbayAdapter } from "@ai-ec/adapter-ebay";
import { checkEbayCondition, type CategoryCondition, type ConditionCheck } from "@ai-ec/core";
import { categoryConditionsCacheKey, readTaxonomyCache, writeTaxonomyCache, type Database } from "@ai-ec/db";

/** A refusal rests on an answer at most this old: eBay adds conditions to categories. */
const RECHECK_REFUSAL_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * An eBay that cannot be asked blocks nothing: the condition goes as it is and eBay decides,
 * as it did before this check existed.
 */
export async function checkConditionForCategory(
  db: Database,
  adapter: Pick<EbayAdapter, "getApplicationAccessToken" | "getConditionPolicies">,
  categoryId: string,
  condition: string,
): Promise<ConditionCheck> {
  const key = categoryConditionsCacheKey(categoryId);
  try {
    const kept = await readTaxonomyCache<CategoryCondition[]>(db, key);
    if (kept) {
      const answer = checkEbayCondition(condition, kept);
      if (answer.status === "ok") return answer;
      if (await readTaxonomyCache(db, key, new Date(), RECHECK_REFUSAL_AFTER_MS)) return answer;
    }
    const fresh = (await adapter.getConditionPolicies(await adapter.getApplicationAccessToken(), categoryId)).map(
      ({ conditionId, needsDetails }): CategoryCondition => ({ conditionId, needsDetails }),
    );
    if (fresh.length > 0) await writeTaxonomyCache(db, key, fresh);
    return checkEbayCondition(condition, fresh);
  } catch (err) {
    console.warn("ebay condition check skipped", { categoryId, error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
    return checkEbayCondition(condition, []);
  }
}
