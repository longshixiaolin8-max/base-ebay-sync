import {
  aspectCorrections,
  applyStandardAspectFallbacks,
  findMissingRequiredAspects,
  ItemCondition,
  mergeMerchantAspects,
  oldValuesInText,
  validateMerchantAspects,
  withConditionLine,
  withCorrectedAspectLines,
  type AspectCorrection,
  type ConditionCheck,
  type ItemAspectSpec,
} from "@ai-ec/core";
import { aiListingDraft, aspectSpecsCacheKey, productMaster, readTaxonomyCache, setMerchantAspects, withConditionChoice } from "@ai-ec/db";
import { recordAuditLog, type getDb } from "@ai-ec/lambda-shared";
import { and, eq } from "drizzle-orm";
import { refusedAspectsJa } from "./aspect-refusal.js";

type Db = ReturnType<typeof getDb>;
type Draft = typeof aiListingDraft.$inferSelect;

export class DetailsRefused extends Error {
  constructor(
    readonly status: 400 | 409,
    readonly body: { error: string; message?: string } & Record<string, unknown>,
  ) {
    super(body.message ?? body.error);
    this.name = "DetailsRefused";
  }
}

/** What saving would change, checked but not saved. */
export interface DetailsPlan {
  aspects: Record<string, string>;
  corrections: AspectCorrection[];
  itemSpecifics: Record<string, string | null>;
  descriptionHtmlEn: string;
}

export async function planAspects(db: Db, tenantId: string, productId: string, draft: Draft, itemSpecifics: Record<string, unknown>): Promise<DetailsPlan> {
  const [owner] = await db
    .select({ merchantAspects: productMaster.merchantAspects })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  const before = mergeMerchantAspects(draft.itemSpecifics, owner?.merchantAspects);
  const typed = Object.fromEntries(Object.entries(itemSpecifics).map(([k, v]) => [k, typeof v === "string" ? v : null]));
  const changed = aspectCorrections(before, typed);
  const categoryId = draft.categoryCandidates?.[0]?.ebayCategoryId;
  const specs = changed.length > 0 && categoryId ? ((await readTaxonomyCache<ItemAspectSpec[]>(db, aspectSpecsCacheKey(categoryId))) ?? null) : null;
  const check = validateMerchantAspects(Object.fromEntries(changed.map((c) => [c.name, c.after ?? ""])), specs);
  if (!check.ok) throw new DetailsRefused(400, { error: "invalid_aspects", details: check.errors, message: refusedAspectsJa(changed, specs) });

  const corrections = aspectCorrections(before, check.aspects);
  return {
    aspects: check.aspects,
    corrections,
    itemSpecifics: { ...before, ...Object.fromEntries(corrections.map((c) => [c.name, c.after])) },
    descriptionHtmlEn: withCorrectedAspectLines(draft.descriptionHtmlEn ?? "", corrections),
  };
}

export async function saveAspects(db: Db, tenantId: string, actor: string, productId: string, draft: Draft, plan: DetailsPlan): Promise<void> {
  if (plan.corrections.length > 0) await setMerchantAspects(db, tenantId, productId, plan.aspects);
  await db
    .update(aiListingDraft)
    .set({ itemSpecifics: plan.itemSpecifics, ...(plan.descriptionHtmlEn !== draft.descriptionHtmlEn && plan.descriptionHtmlEn ? { descriptionHtmlEn: plan.descriptionHtmlEn } : {}) })
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draft.id)));
  await recordAuditLog(db, {
    tenantId,
    actor,
    action: "ai_draft_item_specifics_corrected",
    entityType: "ai_listing_draft",
    entityId: draft.id,
    before: { itemSpecifics: draft.itemSpecifics },
    after: { itemSpecifics: plan.itemSpecifics },
  });
}

/** Answers the description with its condition line corrected, for the screen to show. */
export async function saveCondition(db: Db, tenantId: string, actor: string, draft: Draft, condition: ItemCondition): Promise<string> {
  const descriptionHtmlEn = withConditionLine(draft.descriptionHtmlEn, condition);
  await db
    .update(aiListingDraft)
    .set({
      condition,
      descriptionHtmlEn,
      // Kept when the English is written again (keptSellerChoices).
      humanCorrectedFields: withConditionChoice(draft.humanCorrectedFields, draft.condition, condition),
    })
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draft.id)));
  await recordAuditLog(db, {
    tenantId,
    actor,
    action: "ai_draft_condition_corrected",
    entityType: "ai_listing_draft",
    entityId: draft.id,
    before: { condition: draft.condition },
    after: { condition },
  });
  return descriptionHtmlEn;
}

/** What eBay asks of the listing's category. */
export interface CategoryRules {
  requiredAspects(categoryId: string): Promise<string[]>;
  checkCondition(categoryId: string, condition: string): Promise<ConditionCheck>;
}

/**
 * Item details and condition of a listing that is on eBay (decision 178). Everything is checked
 * before anything is saved: what eBay would refuse must not be left here as if it were there.
 */
export async function changeLiveDetails(
  db: Db,
  ctx: { tenantId: string; actor: string; rules: CategoryRules },
  productId: string,
  draft: Draft,
  body: { itemSpecifics?: unknown; condition?: unknown },
): Promise<{ itemSpecifics: Record<string, string | null>; condition: string; descriptionHtmlEn: string; stillInText: string[] }> {
  const typed = body.itemSpecifics ?? {};
  if (typeof typed !== "object" || Array.isArray(typed)) throw new DetailsRefused(400, { error: "itemSpecifics_required" });
  const parsed = ItemCondition.safeParse(body.condition ?? draft.condition);
  if (!parsed.success) throw new DetailsRefused(400, { error: "invalid_condition", message: "商品の状態を選び直してください。" });
  const condition = parsed.data;

  const plan = await planAspects(db, ctx.tenantId, productId, draft, typed as Record<string, unknown>);
  const newCondition = condition !== draft.condition;
  if (plan.corrections.length === 0 && !newCondition) throw new DetailsRefused(400, { error: "nothing_to_change", message: "変わったところがありません。" });

  const categoryId = draft.categoryCandidates?.[0]?.ebayCategoryId;
  if (categoryId && plan.corrections.length > 0) {
    const required = await ctx.rules.requiredAspects(categoryId);
    const missing = findMissingRequiredAspects(applyStandardAspectFallbacks(plan.itemSpecifics, required), required);
    if (missing.length > 0) throw new DetailsRefused(409, { error: "required_aspects_missing", missing, message: `eBay の必須項目が空です。入れてから送ってください: ${missing.join("、")}` });
  }
  if (categoryId && newCondition) {
    const check = await ctx.rules.checkCondition(categoryId, condition);
    // The update would leave it out without a word, and eBay would keep the old one.
    if (check.status !== "ok") {
      throw new DetailsRefused(409, {
        error: "condition_not_allowed",
        ...(check.status === "not_allowed" ? { allowed: check.allowed } : {}),
        message: "選んだ商品の状態は、eBay のこのカテゴリでは使えません。ほかの状態を選んでください。",
      });
    }
  }

  if (plan.corrections.length > 0) await saveAspects(db, ctx.tenantId, ctx.actor, productId, draft, plan);
  const descriptionHtmlEn = newCondition ? await saveCondition(db, ctx.tenantId, ctx.actor, { ...draft, descriptionHtmlEn: plan.descriptionHtmlEn }, condition) : plan.descriptionHtmlEn;
  return { itemSpecifics: plan.itemSpecifics, condition, descriptionHtmlEn, stillInText: oldValuesInText(draft.titleEn ?? "", plan.descriptionHtmlEn, plan.corrections) };
}
