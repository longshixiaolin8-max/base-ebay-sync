import { AiCapacityError, type AIModelClient, generateEbayListing, meterModelClient, PHOTO_ANALYSIS_MAX_IMAGES, publicPhotoImage, readAspectsFromPhotos } from "@ai-ec/ai";
import {
  type AIGeneratedListing,
  AI_RESOLVABLE_GAPS,
  analyzeProduct,
  BUILTIN_GLOSSARY,
  buildIdempotencyKey,
  contentHash,
  type ItemAspectSpec,
  photoAspectsNote,
  isTranslationOnly,
  mergeMerchantAspects,
  rulesCompleteOnceTranslated,
  type RuleListingResult,
  type RuleSourceProduct,
  withPendingPhrases,
  translateJa,
  translationPhrases,
  translationPrompt,
  validateTranslations,
  type ChannelType,
  autoPublishLimit,
  evaluateAutoPublish,
  describesAnotherProduct,
  guardPrice,
  draftChannels,
  RULE_ENGINE_VERSION,
  type RuleGap,
  withIdempotency,
  withConditionLine,
  withoutKeywordLines,
} from "@ai-ec/core";
import {
  type AiAdmissionRefusal,
  aiListingDraft,
  channelListings,
  clearListingHold,
  approvedContentKey,
  settleScheduledPublish,
  getAutoPublishPolicy,
  getProfitPolicy,
  getServiceState,
  loadGuardProduct,
  getTenantBillingStatus,
  keptHumanEnglish,
  keptSellerChoices,
  type ListingHoldReason,
  nextAiAdmissionTime,
  productMaster,
  readTaxonomyCache,
  sellerMustConfirm,
  tryReserveAutoPublishSlot,
  writeTaxonomyCache,
  closeFailedRewrites,
  upsertListingHold,
} from "@ai-ec/db";
import {
  admitAiProcessing,
  admitAiTranslation,
  aiCapacityMessage,
  aiRefusalMessage,
  claimJobs,
  completeJob,
  createPlatformAiClient,
  deferJob,
  enqueue,
  failJob,
  getDb,
  getFxQuote,
  getQueueUrls,
  getIdempotencyStore,
  readBaseItemCategories,
  recordAuditLog,
  recordRepeatedSyncError,
  recordSyncError,
  resolveProductSyncErrors,
  releaseAiProcessing,
  settleAiCalls,
  settleAiTranslation,
  TRANSLATION_CACHE_MAX_AGE_MS,
  translationKey,
} from "@ai-ec/lambda-shared";
import { and, desc, eq } from "drizzle-orm";
import { buildRuleDraft, createTaxonomyClient, memoizedLearned, newRuleRunStats, type RuleRunStats, type TaxonomyClient } from "./rule-draft.js";

interface AiGenerateMessage {
  type: "ai_generate";
  tenantId: string;
  productId: string;
  /** Set by the merchant's "retry" on a review-queue item: evaluates the same content again
   *  (new AI key, AI allowance reset, newly learned category) instead of replaying the
   *  cached outcome of the last evaluation. */
  retry?: string;
  /** The seller asked only for the text, to read it first: it waits for approval even while
   *  auto-publish is on. */
  reviewFirst?: boolean;
}

// Mirrors the old SQS event source's batchSize (5) -- see infra/lib/lambda-stack.ts.
const BATCH_SIZE = 5;

/** Thrown inside the idempotency-guarded callback when the AI admission (monthly count,
 *  JST-day count or monthly cost budget) refuses the reservation -- distinguishes "wait
 *  until the limit resets" from a genuine failure that should be retried. */
class AiQuotaExceededError extends Error {
  constructor(readonly reason: AiAdmissionRefusal) {
    super(aiRefusalMessage(reason));
    this.name = "AiQuotaExceededError";
  }
}

/** Protect mode (V14.1): no paid AI work. Rule-based drafts cost nothing and still run;
 *  a product that needs AI waits this long before it is looked at again. */
class AiPausedError extends Error {
  constructor() {
    super("AI paused (protect mode)");
    this.name = "AiPausedError";
  }
}
const PROTECT_MODE_RECHECK_MS = 60 * 60_000;

type Db = ReturnType<typeof getDb>;

/**
 * V14 §3: publish to eBay without a click when the draft passes the merchant's
 * pre-approved conditions (evaluateAutoPublish). Otherwise the listing stays
 * pending_approval and the hold reasons are audit-logged so the merchant sees why.
 *
 * Runs inside the idempotency-guarded callback, so a redelivered job never enqueues a
 * second publish. Never throws: the draft is already saved and paid for, so a failure here
 * leaves the item waiting for manual approval instead of regenerating it.
 */
async function autoPublishIfApproved(
  db: Db,
  tenantId: string,
  product: { id: string; priceJpy: number; title: string; descriptionJa: string; brand: string | null },
  listing: AIGeneratedListing,
  ask: { confirmFirst: boolean; categoryFromShop: boolean },
): Promise<void> {
  try {
    const policy = await getAutoPublishPolicy(db, tenantId);
    if (!policy.enabled) return; // the default: no audit noise for merchants who never opted in
    const decision = evaluateAutoPublish(policy, {
      product,
      draft: listing,
      anotherProduct: describesAnotherProduct(product.title, product.descriptionJa),
      ...ask,
    });
    if (!decision.publish) {
      await recordAuditLog(db, {
        tenantId,
        actor: "system:auto-publish",
        action: "ebay_auto_publish_held",
        entityType: "product",
        entityId: product.id,
        after: { reasons: decision.reasons, matchedKeywords: decision.matchedKeywords },
      });
      return;
    }
    // V15: an automatic listing needs a price proven to keep the merchant's minimum profit.
    const priceHold = await profitGuardHold(db, tenantId, product.id);
    if (priceHold) {
      await recordAuditLog(db, {
        tenantId,
        actor: "system:auto-publish",
        action: "ebay_auto_publish_held",
        entityType: "product",
        entityId: product.id,
        after: { reasons: priceHold },
      });
      return;
    }
    // The plan's limit, not a number the seller sets (policy.maxPerDay is no longer used).
    const limit = autoPublishLimit((await getTenantBillingStatus(db, tenantId))?.plan ?? "standard");
    if (!(await tryReserveAutoPublishSlot(db, tenantId, limit))) {
      await recordAuditLog(db, {
        tenantId,
        actor: "system:auto-publish",
        action: "ebay_auto_publish_held",
        entityType: "product",
        entityId: product.id,
        after: { reasons: ["plan_limit_reached"], limit },
      });
      return;
    }
    const approvedContent = await approvedContentKey(db, tenantId, product.id);
    await enqueue(getQueueUrls().ebaySync, { type: "ebay_publish", tenantId, productId: product.id, auto: true, ...(approvedContent ? { approvedContent } : {}) }, `${tenantId}:ebay-publish:${product.id}`);
    await recordAuditLog(db, {
      tenantId,
      actor: "system:auto-publish",
      action: "ebay_listing_publish_approved",
      entityType: "product",
      entityId: product.id,
      after: { auto: true, policy },
    });
  } catch (err) {
    await recordSyncError(db, {
      tenantId,
      channel: "ebay",
      productId: product.id,
      errorCode: "auto_publish_failed",
      errorMessage: (err as Error).message,
      payload: {},
    });
  }
}

/** The profit guard's hold reasons for this product right now, or null when its price is safe. */
async function profitGuardHold(db: Db, tenantId: string, productId: string): Promise<string[] | null> {
  const profitPolicy = await getProfitPolicy(db, tenantId);
  if (!profitPolicy) return ["profit_policy_missing"];
  const [row] = await db
    .select({ priceJpy: productMaster.priceJpy, costJpy: productMaster.costJpy, shippingCostUsdCents: productMaster.shippingCostUsdCents })
    .from(productMaster)
    .where(eq(productMaster.id, productId))
    .limit(1);
  if (!row) return ["price_out_of_range"];
  const guarded = guardPrice(profitPolicy, await loadGuardProduct(db, tenantId, row), await getFxQuote(db), null);
  return guarded.ok ? null : guarded.reasons;
}

async function onEbay(db: Db, productId: string): Promise<"live" | "ended" | "confirm_first" | "no"> {
  const [row] = await db
    .select({ status: channelListings.status, externalId: channelListings.externalId, lastError: channelListings.lastError })
    .from(channelListings)
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  // externalId is only ever set by a successful publish and never cleared; a failed update
  // marks the row "error" but the listing is still on eBay. "delisted" is set by offboarding
  // and when a listing is found to have ended on eBay itself (inventory-diff-check).
  if (row?.status === "delisted") return "ended";
  if (row?.externalId) return "live";
  return sellerMustConfirm(row) ? "confirm_first" : "no";
}

type ProductRow = typeof productMaster.$inferSelect;
type DraftSource = "rules" | "translation" | "ai";

/**
 * Saves a draft (rules or AI) and moves the product forward: one pending_approval row per
 * other implemented channel, the first draft moves the product to "ai_generated", and the
 * eBay side gets an update (already live) or the merchant's auto-publish decision.
 */
async function saveDraftAndAdvance(db: Db, tenantId: string, product: ProductRow, listing: AIGeneratedListing, source: DraftSource): Promise<{ firstDraft: boolean }> {
  const [previous] = await db
    .select({
      id: aiListingDraft.id,
      human: aiListingDraft.humanCorrectedFields,
      priceUsdCents: aiListingDraft.suggestedPriceUsd,
      priceSetBy: aiListingDraft.priceSetBy,
      priceJpy: aiListingDraft.sourcePriceJpy,
      notes: aiListingDraft.internalNotes,
    })
    .from(aiListingDraft)
    .where(eq(aiListingDraft.productId, product.id))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(1);
  // English the merchant wrote in the admin screen survives a regeneration while the Japanese
  // it was written for is unchanged (a price or stock change on BASE does not undo it).
  const kept = keptHumanEnglish(previous?.human, product);
  const own = keptSellerChoices(previous, { priceJpy: product.priceJpy, condition: listing.condition });
  const { condition: _choice, ...english } = kept?.human ?? {};
  const human = { ...english, ...(own.condition ? { condition: previous!.human!.condition } : {}) };
  const descriptionHtmlEn = kept?.descriptionHtmlEn ?? listing.descriptionHtmlEn;
  await db.insert(aiListingDraft).values({
    tenantId,
    productId: product.id,
    sourceContentHash: product.contentHash,
    sourcePriceJpy: product.priceJpy,
    titleEn: kept?.titleEn ?? listing.titleEn,
    descriptionHtmlEn: own.condition ? withConditionLine(descriptionHtmlEn, own.condition) : descriptionHtmlEn,
    humanCorrectedFields: Object.keys(human).length > 0 ? human : null,
    categoryCandidates: listing.categoryCandidates,
    itemSpecifics: listing.itemSpecifics,
    condition: own.condition ?? listing.condition,
    seoKeywords: listing.seoKeywords,
    suggestedPriceUsd: own.price?.suggestedPriceUsd ?? (listing.suggestedPriceUsd ? Math.round(listing.suggestedPriceUsd * 100) : null),
    priceSetBy: own.price?.priceSetBy ?? null,
    internalNotes: own.internalNotes,
    confidenceFlags: listing.confidenceFlags,
    needsHumanReview: listing.needsHumanReview,
    reviewNotes: listing.reviewNotes,
    generationSource: source,
    promptVersion: source === "ai" ? null : RULE_ENGINE_VERSION,
  });
  await clearListingHold(db, product.id);

  // One pending_approval row per channel this draft could be published to -- not hardcoded
  // to "ebay" (see docs/adding-a-channel.md and draftChannels(): every other channel for a
  // BASE product, eBay itself for a product listed from this app on eBay alone).
  for (const channel of draftChannels(product.sourceChannel as ChannelType)) {
    await db
      .insert(channelListings)
      .values({ tenantId, productId: product.id, channel, status: "pending_approval" })
      .onConflictDoNothing({ target: [channelListings.productId, channelListings.channel] });
  }

  // Only a first draft moves the product forward. A regeneration (the BASE content
  // changed) must not pull an already-listed "active" product back to "ai_generated".
  await db
    .update(productMaster)
    .set({ status: "ai_generated", updatedAt: new Date() })
    .where(and(eq(productMaster.id, product.id), eq(productMaster.status, "draft")));

  await recordAuditLog(db, {
    tenantId,
    actor: source === "rules" ? "system:rule-listing" : "system:ai-generate-worker",
    action: "ai_listing_generated",
    entityType: "product",
    entityId: product.id,
    after: { needsHumanReview: listing.needsHumanReview, titleEn: listing.titleEn, source },
  });
  return { firstDraft: !previous };
}

/** Publishes or updates on eBay after a draft is saved (see autoPublishIfApproved). */
async function afterDraft(db: Db, message: AiGenerateMessage, product: ProductRow, listing: AIGeneratedListing, firstDraft: boolean, categoryFromShop = false): Promise<void> {
  const { tenantId } = message;
  if (!draftChannels(product.sourceChannel as ChannelType).includes("ebay")) return;
  // Approved for a time to come: auto-publish neither goes ahead of it nor replaces it.
  if ((await settleScheduledPublish(db, tenantId, product.id, "system:ai-generate-worker")) !== "none") return;
  const ebay = await onEbay(db, product.id);
  if (ebay === "live") {
    if (firstDraft) {
      // Live on eBay before this platform ever drafted it: a listing the merchant linked by
      // hand, whose eBay text the merchant wrote. No draft overwrites it unasked: only the
      // English the merchant writes on the product's page goes there (decision 215). Nothing is
      // waiting for an approval either, so the product does not join 確認待ち.
      await db
        .update(productMaster)
        .set({ status: "active", updatedAt: new Date() })
        .where(and(eq(productMaster.id, product.id), eq(productMaster.status, "ai_generated")));
      await recordAuditLog(db, {
        tenantId,
        actor: "system:rule-listing",
        action: "ebay_update_held_linked_listing",
        entityType: "product",
        entityId: product.id,
        after: { titleEn: listing.titleEn },
      });
      return;
    }
    // A regeneration for a listing that is already on eBay: the fresh draft goes out as an
    // update, never as a second publish (which would create the listing again).
    await enqueue(
      getQueueUrls().ebaySync,
      { type: "ebay_update", tenantId, productId: product.id },
      `${tenantId}:ebay-update:${product.id}:${product.contentHash}`,
    );
    // One that ended goes back on eBay only when the seller says so, never by auto-publish.
  } else if (ebay !== "ended" && !message.reviewFirst) {
    await autoPublishIfApproved(db, tenantId, product, listing, { confirmFirst: ebay === "confirm_first", categoryFromShop });
  }
}

async function holdForReview(
  db: Db,
  tenantId: string,
  product: ProductRow,
  gaps: RuleGap[],
  missingAspects: string[],
  reason: ListingHoldReason,
  ebayCategoryId: string | null = null,
): Promise<void> {
  await upsertListingHold(db, { tenantId, productId: product.id, contentHash: product.contentHash, gaps, missingAspects, reason, ebayCategoryId });
  await recordAuditLog(db, {
    tenantId,
    actor: "system:rule-listing",
    action: "listing_held_for_review",
    entityType: "product",
    entityId: product.id,
    after: { gaps, missingAspects, reason, ebayCategoryId },
  });
}

export type GenerationOutcome = "rules" | "translation" | "ai" | "held";

// Validated phrase translations (AI's, or the seller's own from the listing screen) are kept a
// year per tenant in lambda-shared's translationKey entries: the same word is paid for once.

/**
 * V16: translations for the Japanese words the glossary lacks -- from this tenant's cache,
 * else one small AI call (validated). Null when this path does not apply or the answer was
 * unusable; the caller then continues exactly as before V16.
 */
async function translateMissingWords(
  db: Db,
  tenantId: string,
  source: RuleSourceProduct,
  ctx: { aiAllowed: boolean; model: (plan: string) => AIModelClient | null },
  /** Would the rules (eBay category step included) finish with this glossary? */
  wouldComplete: (glossary: Record<string, string>) => Promise<boolean>,
): Promise<{ glossary: Record<string, string>; aiCalled: boolean; phrases: string[] } | null> {
  const untranslated = [...translateJa(source.titleJa).untranslated];
  const brand = source.brand?.normalize("NFKC").trim();
  if (brand && !/^[\x20-\x7e]+$/.test(brand)) untranslated.push(...translateJa(brand).untranslated);
  const phrases = translationPhrases(untranslated);
  if (!phrases) return null;

  const known: Record<string, string> = {};
  const missing: string[] = [];
  for (const phrase of phrases) {
    const hit = await readTaxonomyCache<string>(db, translationKey(tenantId, phrase), new Date(), TRANSLATION_CACHE_MAX_AGE_MS);
    if (typeof hit === "string") known[phrase] = hit;
    else missing.push(phrase);
  }
  if (missing.length === 0) return { glossary: { ...BUILTIN_GLOSSARY, ...known }, aiCalled: false, phrases };
  // Only pay for a translation that can finish the draft by itself: the rules, the eBay
  // category and its required aspects must all work out with the missing words pending.
  const pending = withPendingPhrases(missing, { ...BUILTIN_GLOSSARY, ...known });
  if (!rulesCompleteOnceTranslated(source, missing, { ...BUILTIN_GLOSSARY, ...known }) || !(await wouldComplete(pending))) return null;

  const billing = await getTenantBillingStatus(db, tenantId);
  const model = ctx.model(billing?.plan ?? "standard");
  if (!model) return null;
  if (!ctx.aiAllowed) throw new AiPausedError();
  const admission = await admitAiTranslation(db, tenantId, billing?.plan ?? "standard", process.env);
  if (!admission.ok) throw new AiQuotaExceededError(admission.reason);
  const metered = meterModelClient(model);
  let raw: unknown;
  try {
    raw = await metered.client.generateJson(translationPrompt(missing));
  } catch (err) {
    await releaseAiProcessing(db, admission.reservation);
    throw err;
  }
  await settleAiTranslation(db, admission.reservation, metered.calls, process.env);
  const check = validateTranslations(missing, raw);
  if (!check.ok) {
    await recordAuditLog(db, {
      tenantId,
      actor: "system:ai-generate-worker",
      action: "ai_translation_rejected",
      entityType: "translation",
      entityId: missing.join(" "),
      after: { reason: check.reason },
    });
    return null;
  }
  for (const [phrase, en] of Object.entries(check.translations)) await writeTaxonomyCache(db, translationKey(tenantId, phrase), en);
  return { glossary: { ...BUILTIN_GLOSSARY, ...known, ...check.translations }, aiCalled: true, phrases };
}

/** A photo reading is a help, not a step the listing waits for. */
const PHOTO_READ_TIMEOUT_MS = 45_000;

/**
 * The required item specifics the BASE text does not answer, read once from the product's
 * photos (kept for this text and these photos). Null whenever it cannot be done -- no photo the
 * AI may read, the allowance or today's free quota used up, an unreadable answer -- and the
 * draft then goes on as it would without photos. Free pool only: this never reaches a billed
 * key. The Free plan's few daily AI uses are left for the translations a listing cannot do
 * without; its sellers have the 写真から下書き button.
 */
async function readPhotoAspects(
  db: Db,
  tenantId: string,
  product: ProductRow,
  open: readonly ItemAspectSpec[],
  ctx: { aiAllowed: boolean; photoModel: (plan: string) => AIModelClient | null },
): Promise<Record<string, string | null> | null> {
  const photoUrls = product.images.filter((url) => publicPhotoImage(url)).slice(0, PHOTO_ANALYSIS_MAX_IMAGES);
  if (open.length === 0 || photoUrls.length === 0 || !ctx.aiAllowed) return null;
  const facts = contentHash({ title: product.title, descriptionHtml: product.descriptionJa, priceJpy: 0, images: product.images });
  const key = `photoaspects:v1:${tenantId}:${product.id}:${facts}:${open.map((a) => a.name).join("|")}`;
  const known = await readTaxonomyCache<Record<string, string | null>>(db, key, new Date(), TRANSLATION_CACHE_MAX_AGE_MS);
  if (known) return known;

  const plan = (await getTenantBillingStatus(db, tenantId))?.plan ?? "standard";
  const model = plan === "free" ? null : ctx.photoModel(plan);
  if (!model) return null;
  const admission = await admitAiProcessing(db, tenantId, plan, process.env);
  if (!admission.ok) return null;
  const metered = meterModelClient(model);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sellerNotes = `${product.title}\n${withoutKeywordLines(product.descriptionJa).slice(0, 1500)}`;
    const read = await Promise.race([
      readAspectsFromPhotos(metered.client, { photoUrls, sellerNotes }, open),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("photo reading timed out")), PHOTO_READ_TIMEOUT_MS);
      }),
    ]);
    await settleAiCalls(db, admission.reservation, metered.calls, process.env);
    await writeTaxonomyCache(db, key, read);
    return read;
  } catch (err) {
    await releaseAiProcessing(db, admission.reservation);
    // The model's words are never logged, only what kind of failure it was.
    console.log(JSON.stringify({ event: "photo_aspects_skipped", reason: (err as Error).name }));
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const ITEM_TYPE_GAPS: ReadonlySet<RuleGap> = new Set<RuleGap>(["no_category_rule", "ambiguous_category"]);

/** The product's name does not say what kind of item it is, as far as its known words go. */
function itemTypeUnclear(source: RuleSourceProduct, gaps: readonly RuleGap[]): boolean {
  if (gaps.some((g) => ITEM_TYPE_GAPS.has(g))) return true;
  if (!gaps.includes("untranslated_title")) return false;
  const pending = translationPhrases(translateJa(source.titleJa).untranslated);
  return pending !== null && analyzeProduct(source, withPendingPhrases(pending)).gaps.some((g) => ITEM_TYPE_GAPS.has(g));
}

/**
 * V14.4: one product, rules first.
 *  1. The rule engine builds the draft from the merchant's own data (no AI call).
 *  2. Only if a gap remains that AI can legitimately close (translation, an unclear item
 *     type, unfilled eBay aspects) -- and an AI key and the plan's AI allowance exist --
 *     does AI write the draft, exactly as before V14.4.
 *  3. Otherwise the product waits in the merchant's review queue with every gap named.
 *     Nothing is guessed to make it publishable.
 */
async function generateOne(
  db: Db,
  message: AiGenerateMessage,
  product: ProductRow,
  ctx: {
    aiAllowed: boolean;
    model: (plan: string) => AIModelClient | null;
    photoModel: (plan: string) => AIModelClient | null;
    taxonomy: () => Promise<TaxonomyClient | null>;
    learned: ReturnType<typeof memoizedLearned>;
    stats: RuleRunStats;
  },
): Promise<GenerationOutcome> {
  const source: RuleSourceProduct = {
    titleJa: product.title,
    descriptionJa: product.descriptionJa,
    brand: product.brand,
    material: product.material,
    sizeLabel: product.sizeLabel,
    priceJpy: product.priceJpy,
    imageCount: product.images.length,
    merchantAspects: product.merchantAspects,
    // Unreadable policy = no estimates: the product waits for the merchant instead.
    estimateAspects: (await getAutoPublishPolicy(db, message.tenantId).catch(() => null))?.estimateRequiredAspects === true,
  };
  const deps = { taxonomy: await ctx.taxonomy(), learned: ctx.learned, stats: ctx.stats };
  /** The rule draft, with the photos asked about what the BASE text leaves open. */
  const draftByRules = async (glossary?: Readonly<Record<string, string>>) => {
    let draft = await buildRuleDraft(db, message.tenantId, source, deps, glossary);
    // What the item is, from the category the seller put it in on BASE. Asked once per run.
    if (!draft.ok && source.shopCategories === undefined && itemTypeUnclear(source, draft.gaps)) {
      source.shopCategories = await readBaseItemCategories(db, message.tenantId, product.sku);
      if (source.shopCategories?.own.length) draft = await buildRuleDraft(db, message.tenantId, source, deps, glossary);
    }
    if (source.photoAspects) return draft;
    source.photoAspects = await readPhotoAspects(db, message.tenantId, product, draft.openAspects ?? [], ctx);
    return source.photoAspects ? buildRuleDraft(db, message.tenantId, source, deps, glossary) : draft;
  };
  const fromShop = (r: RuleListingResult) => !!source.shopCategories && r.analysis.categoryFromShop;
  let rules = await draftByRules();
  if (rules.ok) {
    const { firstDraft } = await saveDraftAndAdvance(db, message.tenantId, product, rules.listing, "rules");
    await afterDraft(db, message, product, rules.listing, firstDraft, fromShop(rules));
    return "rules";
  }

  // V16: only a few words could not be translated -- translate just those, let the rules
  // do everything else.
  if (isTranslationOnly(rules.gaps)) {
    const t = await translateMissingWords(db, message.tenantId, source, ctx, async (glossary) =>
      (await buildRuleDraft(db, message.tenantId, source, deps, glossary)).ok,
    );
    if (t) {
      const again = await draftByRules(t.glossary);
      if (again.ok) {
        const listing = {
          ...again.listing,
          reviewNotes: [...again.listing.reviewNotes, `Title words translated by AI (validated): ${t.phrases.join(", ")}`],
        };
        const { firstDraft } = await saveDraftAndAdvance(db, message.tenantId, product, listing, "translation");
        await afterDraft(db, message, product, listing, firstDraft, fromShop(again));
        return "translation";
      }
      rules = again;
    }
  }

  if (!rules.gaps.every((g) => AI_RESOLVABLE_GAPS.has(g))) {
    // A fact only the merchant can give (the item's condition, photos): AI would only guess.
    await holdForReview(db, message.tenantId, product, rules.gaps, rules.missingAspects, "needs_merchant", rules.categoryId);
    return "held";
  }
  const billing = await getTenantBillingStatus(db, message.tenantId);
  const plan = billing?.plan ?? "standard";
  const model = ctx.model(plan);
  if (!model) {
    await holdForReview(db, message.tenantId, product, rules.gaps, rules.missingAspects, "ai_unavailable", rules.categoryId);
    return "held";
  }
  if (!ctx.aiAllowed) throw new AiPausedError();

  // AI path: the reservation covers the monthly count, the JST-day count and the worst-case
  // cost against the plan's AI budget, all or nothing, and is settled to the measured token
  // cost after (V12). Calls served by the Gemini free pool cost nothing.
  const admission = await admitAiProcessing(db, message.tenantId, plan, process.env);
  if (!admission.ok) throw new AiQuotaExceededError(admission.reason);

  const metered = meterModelClient(model);
  let listing: AIGeneratedListing;
  let firstDraft: boolean;
  try {
    listing = await generateEbayListing(metered.client, { ...source, descriptionJa: withoutKeywordLines(source.descriptionJa) });
    // What the merchant entered for this product beats anything the model wrote.
    listing = { ...listing, itemSpecifics: mergeMerchantAspects(listing.itemSpecifics, product.merchantAspects) };
    // Photo readings only fill what is still empty.
    const seen = Object.fromEntries(Object.entries(source.photoAspects ?? {}).filter((e): e is [string, string] => !!e[1] && !listing.itemSpecifics[e[0]]));
    if (Object.keys(seen).length > 0) {
      listing = { ...listing, itemSpecifics: { ...listing.itemSpecifics, ...seen }, reviewNotes: [...listing.reviewNotes, photoAspectsNote(seen)] };
    }
    ({ firstDraft } = await saveDraftAndAdvance(db, message.tenantId, product, listing, "ai"));
    await settleAiCalls(db, admission.reservation, metered.calls, process.env);
  } catch (err) {
    // Refund the whole reservation so a failed attempt (LLM error, guardrail rejection, DB
    // write failure) isn't charged against the tenant's limits.
    await releaseAiProcessing(db, admission.reservation);
    throw err;
  }
  await afterDraft(db, message, product, listing, firstDraft);
  return "ai";
}

const RESOLVED_BY_DRAFT = ["ai_generate_failed", "ai_quota_exceeded", "ai_free_pool_spent"] as const;

/**
 * Claims and processes a batch of pending ai_generate jobs. Despite the queue's name, since
 * V14.4 most products never reach AI: see generateOne.
 */
export async function handler(): Promise<{ processed: number; failed: number; outcomes: Record<GenerationOutcome, number> }> {
  const db = getDb();
  // V14.1 protect mode (funds short): paid AI work waits; rule-based drafts, which cost
  // nothing, keep going, as do inventory and order sync.
  const aiAllowed = (await getServiceState(db)).serviceMode !== "protect";
  const batch = await claimJobs<AiGenerateMessage>("ai_generate", BATCH_SIZE);

  // One client per call: the free-pool router depends on the tenant's plan (the Free plan
  // never reaches a billed key). No key configured: rules only.
  const model = (plan: string): AIModelClient | null => {
    try {
      return createPlatformAiClient(db, process.env, plan, "text");
    } catch {
      return null;
    }
  };
  const photoModel = (plan: string): AIModelClient | null => {
    try {
      return createPlatformAiClient(db, process.env, plan, "photo", { freeOnly: true });
    } catch {
      return null;
    }
  };
  let taxonomyClient: Promise<TaxonomyClient | null> | undefined;
  const taxonomy = () => (taxonomyClient ??= createTaxonomyClient());
  const learned = memoizedLearned(db);
  const stats = newRuleRunStats();

  let processed = 0;
  let failed = 0;
  const outcomes: Record<GenerationOutcome, number> = { rules: 0, translation: 0, ai: 0, held: 0 };

  for (const job of batch) {
    const message = job.payload;
    const idempotencyStore = getIdempotencyStore(message.tenantId);

    try {
      const [product] = await db
        .select()
        .from(productMaster)
        .where(and(eq(productMaster.tenantId, message.tenantId), eq(productMaster.id, message.productId)))
        .limit(1);
      if (!product) throw new Error(`product_master row not found for id ${message.productId}`);

      // A genuine redelivery of an already-evaluated product returns the cached outcome
      // without re-running anything (no second AI charge, no second draft).
      const key = buildIdempotencyKey(message.tenantId, ["ai_generate", product.id, product.contentHash, ...(message.retry ? [message.retry] : [])]);
      const outcome = await withIdempotency(idempotencyStore, key, () => generateOne(db, message, product, { aiAllowed, model, photoModel, taxonomy, learned, stats }));
      if (outcome === "rules" || outcome === "translation" || outcome === "ai" || outcome === "held") outcomes[outcome]++;
      await closeFailedRewrites(db, message.tenantId, product.id);
      // This product's text has been worked out now: "could not" and "waiting for AI" are over.
      await resolveProductSyncErrors(db, { tenantId: message.tenantId, productId: product.id, channel: "ebay", errorCodes: RESOLVED_BY_DRAFT }).catch((err: unknown) => {
        console.error("draft errors", (err as Error).message); // a leftover notice is no reason to draft again
      });
      await completeJob(db, job.id);
      processed++;
    } catch (err) {
      const error = err as Error;
      if (error instanceof AiQuotaExceededError) {
        // V12 §8: wait, don't drop. This job goes back to the queue, due when the limit that
        // refused it resets, without spending a retry attempt. Since V14.4 the rest of the
        // tenant's backlog is NOT deferred with it: most of it lists by rules, with no AI.
        const resumeAt = nextAiAdmissionTime(error.reason, new Date());
        await deferJob(db, job.id, resumeAt, `ai ${error.reason}`);
        await recordRepeatedSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ai_quota_exceeded",
          errorMessage: error.message,
          payload: { jobId: job.id, reason: error.reason, resumeAt: resumeAt.toISOString() },
        });
        continue;
      }
      if (error instanceof AiCapacityError) {
        // Every free model is busy this minute, or today's free pool is spent (the Free
        // plan, or a paying plan with no paid key yet): wait, without spending an attempt.
        await deferJob(db, job.id, error.retryAt, `ai ${error.reason}`);
        if (error.reason === "free_pool_spent") {
          await recordRepeatedSyncError(db, {
            tenantId: message.tenantId,
            channel: "ebay",
            productId: message.productId,
            errorCode: "ai_free_pool_spent",
            errorMessage: aiCapacityMessage(error.retryAt),
            payload: { jobId: job.id, resumeAt: error.retryAt.toISOString() },
          });
        }
        continue;
      }
      if (error instanceof AiPausedError) {
        await deferJob(db, job.id, new Date(Date.now() + PROTECT_MODE_RECHECK_MS), "ai protect mode");
        continue;
      }
      if (error.name !== "IdempotencyInProgressError") {
        await recordRepeatedSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ai_generate_failed",
          errorMessage: error.message,
          payload: { jobId: job.id },
        });
      }
      await failJob(db, job.id, error.message);
      failed++;
    }
  }

  if (batch.length > 0) console.log(JSON.stringify({ event: "listing_generation", ...outcomes, ...stats }));
  return { processed, failed, outcomes };
}
