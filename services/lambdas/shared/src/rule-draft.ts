import {
  analyzeProduct,
  assembleRuleListing,
  categoryKey,
  pickSuggestedCategory,
  type CategorySuggestion,
  type ItemAspectSpec,
  type RuleListingResult,
  type RuleSourceProduct,
} from "@ai-ec/core";
import { aspectSpecsCacheKey, learnedCategories, readTaxonomyCache, writeTaxonomyCache } from "@ai-ec/db";
import type { getDb } from "./db.js";
import { createEbayAdapter, type EbayAppCredentials } from "./ebay.js";
import { getAppCredentials } from "./secrets.js";

type Db = ReturnType<typeof getDb>;

/** eBay's Taxonomy API, the only source of category IDs and required aspects. */
export interface TaxonomyClient {
  suggest(query: string): Promise<CategorySuggestion[]>;
  /** Every aspect of the category with eBay's mode and values (required ones flagged). */
  aspectSpecs(categoryId: string): Promise<ItemAspectSpec[]>;
}

/**
 * The Taxonomy client for one worker run: one application token, fetched only if the run
 * actually has to ask eBay (most answers come from the shared cache). Null when the eBay
 * app is not configured -- then only the merchant's own published history can name a
 * category, and everything else waits for AI or review.
 */
export async function createTaxonomyClient(): Promise<TaxonomyClient | null> {
  let adapter: ReturnType<typeof createEbayAdapter>;
  try {
    adapter = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
  } catch {
    return null;
  }
  let token: Promise<string> | undefined;
  const appToken = () => (token ??= adapter.getApplicationAccessToken());
  return {
    async suggest(query) {
      return adapter.suggestCategories(await appToken(), query);
    },
    async aspectSpecs(categoryId) {
      return adapter.getItemAspectSpecs(await appToken(), categoryId);
    },
  };
}

/** Per-run counters for the V14.4 comparison (AI usage, eBay calls, cache hits). */
export interface RuleRunStats {
  taxonomyCalls: number;
  taxonomyCacheHits: number;
  learnedHits: number;
}

export function newRuleRunStats(): RuleRunStats {
  return { taxonomyCalls: 0, taxonomyCacheHits: 0, learnedHits: 0 };
}

async function cached<T>(db: Db, key: string, stats: RuleRunStats, fetch: () => Promise<T>): Promise<T> {
  const hit = await readTaxonomyCache<T>(db, key);
  if (hit !== undefined) {
    stats.taxonomyCacheHits++;
    return hit;
  }
  stats.taxonomyCalls++;
  const value = await fetch();
  await writeTaxonomyCache(db, key, value);
  return value;
}

/**
 * Builds the rule-based draft for one product. The category comes, in order, from the
 * merchant's own published history for this item type, then from eBay's suggestion for the
 * item type's query (checked to really be that type). eBay errors propagate: a temporary
 * outage must retry the job, not park the product in the review queue.
 */
export async function buildRuleDraft(
  db: Db,
  tenantId: string,
  source: RuleSourceProduct,
  deps: { taxonomy: TaxonomyClient | null; learned: (tenantId: string) => Promise<Map<string, { ebayCategoryId: string; label: string }>>; stats: RuleRunStats },
  /** V16: the built-in glossary plus validated phrase translations, when there are any. */
  glossary?: Readonly<Record<string, string>>,
): Promise<RuleListingResult> {
  const analysis = glossary ? analyzeProduct(source, glossary) : analyzeProduct(source);
  let category: { ebayCategoryId: string; label: string } | null = null;
  let specs: ItemAspectSpec[] | null = null;
  // Only worth an eBay lookup when nothing else already rules the product out.
  const blocked = analysis.gaps.some((g) => g !== "no_images");
  const match = analysis.category;
  if (match?.ok && !blocked) {
    const learned = (await deps.learned(tenantId)).get(categoryKey(match));
    if (learned) {
      deps.stats.learnedHits++;
      category = learned;
    } else if (deps.taxonomy) {
      const taxonomy = deps.taxonomy;
      const suggestions = await cached(db, `suggest:${match.query}`, deps.stats, () => taxonomy.suggest(match.query));
      const picked = pickSuggestedCategory(match, suggestions);
      if (picked) category = { ebayCategoryId: picked.ebayCategoryId, label: picked.label };
    }
    if (category && deps.taxonomy) {
      const taxonomy = deps.taxonomy;
      const id = category.ebayCategoryId;
      // Only the required aspects are kept: nothing reads the others, and a jewelry category's
      // full list (about 40 aspects x up to 300 values) is too large a row to write reliably.
      specs = await cached(db, aspectSpecsCacheKey(id), deps.stats, async () => (await taxonomy.aspectSpecs(id)).filter((a) => a.required));
    }
  }
  const required = specs ? specs.filter((a) => a.required).map((a) => a.name) : null;
  return assembleRuleListing(source, analysis, category, required, { specs, merchant: source.merchantAspects ?? null });
}

/** learnedCategories, read at most once per tenant per worker run. */
export function memoizedLearned(db: Db): (tenantId: string) => Promise<Map<string, { ebayCategoryId: string; label: string }>> {
  const byTenant = new Map<string, Promise<Map<string, { ebayCategoryId: string; label: string }>>>();
  return (tenantId) => {
    let p = byTenant.get(tenantId);
    if (!p) {
      p = learnedCategories(db, tenantId);
      byTenant.set(tenantId, p);
    }
    return p;
  };
}
