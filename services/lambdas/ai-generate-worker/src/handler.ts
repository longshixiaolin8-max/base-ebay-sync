import { createAIModelClient, generateEbayListing, meterModelClient } from "@ai-ec/ai";
import { type AIGeneratedListing, buildIdempotencyKey, type ChannelType, evaluateAutoPublish, otherChannels, withIdempotency } from "@ai-ec/core";
import {
  type AiAdmissionRefusal,
  aiListingDraft,
  channelListings,
  getAutoPublishPolicy,
  getServiceState,
  getTenantBillingStatus,
  nextAiAdmissionTime,
  productMaster,
  tryReserveAutoPublishSlot,
} from "@ai-ec/db";
import {
  admitAiProcessing,
  aiRefusalMessage,
  claimJobs,
  completeJob,
  deferJob,
  deferTenantJobs,
  enqueue,
  failJob,
  getDb,
  getQueueUrls,
  getIdempotencyStore,
  recordAuditLog,
  recordSyncError,
  releaseAiProcessing,
  settleAiCalls,
} from "@ai-ec/lambda-shared";
import { and, eq } from "drizzle-orm";

interface AiGenerateMessage {
  type: "ai_generate";
  tenantId: string;
  productId: string;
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
): Promise<void> {
  try {
    const policy = await getAutoPublishPolicy(db, tenantId);
    if (!policy.enabled) return; // the default: no audit noise for merchants who never opted in
    const decision = evaluateAutoPublish(policy, { product, draft: listing });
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
    if (!(await tryReserveAutoPublishSlot(db, tenantId, policy.maxPerDay))) {
      await recordAuditLog(db, {
        tenantId,
        actor: "system:auto-publish",
        action: "ebay_auto_publish_held",
        entityType: "product",
        entityId: product.id,
        after: { reasons: ["daily_cap_reached"], maxPerDay: policy.maxPerDay },
      });
      return;
    }
    await enqueue(getQueueUrls().ebaySync, { type: "ebay_publish", tenantId, productId: product.id }, `${tenantId}:ebay-publish:${product.id}`);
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

async function isLiveOnEbay(db: Db, productId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: channelListings.status, externalId: channelListings.externalId })
    .from(channelListings)
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  // externalId is only ever set by a successful publish and never cleared; a failed update
  // marks the row "error" but the listing is still on eBay. Only offboarding ends it.
  return Boolean(row?.externalId) && row?.status !== "delisted";
}

/**
 * Claims and processes a batch of pending ai_generate jobs -- what used to arrive as an
 * SQSEvent's Records for a batch-sized Lambda invocation. Whatever triggers this (a Vercel
 * Cron hit, a Supabase database webhook on INSERT) doesn't matter to this function: it just
 * drains whatever's currently claimable, same as the old SQS consumer did per invocation.
 */
export async function handler(): Promise<{ processed: number; failed: number }> {
  const db = getDb();
  // V14.1 protect mode (funds short): paid AI work waits -- jobs stay queued, untouched --
  // while inventory and order sync, which never read this, keep running.
  if ((await getServiceState(db)).serviceMode === "protect") return { processed: 0, failed: 0 };
  const modelClient = createAIModelClient(process.env);
  const batch = await claimJobs<AiGenerateMessage>("ai_generate", BATCH_SIZE);

  let processed = 0;
  let failed = 0;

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

      // Phase 3 of the SaaS conversion ("plan quota enforcement"). The reservation lives
      // *inside* the idempotency-guarded callback (right before the OpenAI call, so a
      // quota-blocked attempt never incurs the AI spend), not before withIdempotency is
      // called at all -- a genuine SQS redelivery of an already-completed generation
      // returns the cached result without ever re-running this callback, so keeping the
      // reservation here (as the old plain increment already did) avoids charging quota a
      // second time for the same logical generation. What changed is that the old
      // check-then-increment was two separate round-trips: two overlapping invocations for
      // *different* products of the same tenant could both read the same pre-increment
      // count and both proceed, breaching the monthly limit.
      // tryReserveMonthlyAiGeneration closes that race in one atomic statement; if the
      // generation attempt then fails, the reservation is released so a failed attempt
      // never permanently consumes quota.
      // V12: the reservation now covers the monthly count, the JST-day count and the
      // worst-case cost of the configured model against the plan's AI budget, all or
      // nothing (tryReserveAiProcessing); it is settled to the measured token cost after.
      const billing = await getTenantBillingStatus(db, message.tenantId);
      const plan = billing?.plan ?? "standard";
      const key = buildIdempotencyKey(message.tenantId, ["ai_generate", product.id, product.contentHash]);

      await withIdempotency(idempotencyStore, key, async () => {
        const admission = await admitAiProcessing(db, message.tenantId, plan, process.env);
        if (!admission.ok) {
          throw new AiQuotaExceededError(admission.reason);
        }

        const metered = meterModelClient(modelClient);
        try {
          const listing = await generateEbayListing(metered.client, {
            titleJa: product.title,
            descriptionJa: product.descriptionJa,
            brand: product.brand,
            material: product.material,
            sizeLabel: product.sizeLabel,
            priceJpy: product.priceJpy,
            imageCount: product.images.length,
          });

          await db.insert(aiListingDraft).values({
            tenantId: message.tenantId,
            productId: product.id,
            sourceContentHash: product.contentHash,
            sourcePriceJpy: product.priceJpy,
            titleEn: listing.titleEn,
            descriptionHtmlEn: listing.descriptionHtmlEn,
            categoryCandidates: listing.categoryCandidates,
            itemSpecifics: listing.itemSpecifics,
            condition: listing.condition,
            seoKeywords: listing.seoKeywords,
            suggestedPriceUsd: listing.suggestedPriceUsd ? Math.round(listing.suggestedPriceUsd * 100) : null,
            confidenceFlags: listing.confidenceFlags,
            needsHumanReview: listing.needsHumanReview,
            reviewNotes: listing.reviewNotes,
          });

          // One pending_approval row per other implemented channel this draft could be
          // published to -- not hardcoded to "ebay" any more. The same AI draft (English
          // title/description/condition) is reused across every destination channel; nothing
          // here is eBay-specific. See docs/adding-a-channel.md and otherChannels()'s own doc
          // comment: this is already N-channel-safe, same fix applied to the sale-application
          // outbox (applySaleWithOutbox).
          for (const channel of otherChannels(product.sourceChannel as ChannelType)) {
            await db
              .insert(channelListings)
              .values({ tenantId: message.tenantId, productId: product.id, channel, status: "pending_approval" })
              .onConflictDoNothing({ target: [channelListings.productId, channelListings.channel] });
          }

          // Only a first draft moves the product forward. A regeneration (the BASE content
          // changed) must not pull an already-listed "active" product back to "ai_generated".
          await db
            .update(productMaster)
            .set({ status: "ai_generated", updatedAt: new Date() })
            .where(and(eq(productMaster.id, product.id), eq(productMaster.status, "draft")));

          await recordAuditLog(db, {
            tenantId: message.tenantId,
            actor: "system:ai-generate-worker",
            action: "ai_listing_generated",
            entityType: "product",
            entityId: product.id,
            after: { needsHumanReview: listing.needsHumanReview, titleEn: listing.titleEn },
          });

          await settleAiCalls(db, admission.reservation, metered.calls, process.env);
          if (otherChannels(product.sourceChannel as ChannelType).includes("ebay")) {
            if (await isLiveOnEbay(db, product.id)) {
              // A regeneration for a listing that is already on eBay: the fresh draft goes out
              // as an update, never as a second publish (which would create the listing again).
              await enqueue(
                getQueueUrls().ebaySync,
                { type: "ebay_update", tenantId: message.tenantId, productId: product.id },
                `${message.tenantId}:ebay-update:${product.id}:${product.contentHash}`,
              );
            } else {
              await autoPublishIfApproved(db, message.tenantId, product, listing);
            }
          }
          return listing;
        } catch (err) {
          // Refund the whole reservation so a failed attempt (LLM error, guardrail
          // rejection, DB write failure) isn't charged against the tenant's limits. Tokens a
          // failed call did burn are a platform cost, tracked in the provider's own billing.
          await releaseAiProcessing(db, admission.reservation);
          throw err;
        }
      });
      await completeJob(db, job.id);
      processed++;
    } catch (err) {
      const error = err as Error;
      if (error instanceof AiQuotaExceededError) {
        // V12 §8: wait, don't drop. The job goes back to the queue, due when the limit that
        // refused it resets (next JST day, or next month), without spending a retry attempt.
        // Inventory and order sync are separate job types and keep running meanwhile.
        // The refusal is about the tenant, not this product, so the tenant's whole waiting
        // backlog moves with it in one statement: no claim-refuse-defer churn (and no error
        // row per product) for every invocation until the reset.
        const resumeAt = nextAiAdmissionTime(error.reason, new Date());
        await deferJob(db, job.id, resumeAt, `ai ${error.reason}`);
        const alsoDeferred = await deferTenantJobs(db, "ai_generate", message.tenantId, resumeAt, `ai ${error.reason}`);
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ai_quota_exceeded",
          errorMessage: error.message,
          payload: { jobId: job.id, reason: error.reason, resumeAt: resumeAt.toISOString(), alsoDeferred },
        });
        continue;
      }
      if (error.name !== "IdempotencyInProgressError") {
        await recordSyncError(db, {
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

  return { processed, failed };
}
