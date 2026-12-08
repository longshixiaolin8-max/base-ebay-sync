import { createAIModelClient, generateEbayListing, meterModelClient } from "@ai-ec/ai";
import { buildIdempotencyKey, type ChannelType, otherChannels, withIdempotency } from "@ai-ec/core";
import { type AiAdmissionRefusal, aiListingDraft, channelListings, getTenantBillingStatus, nextAiAdmissionTime, productMaster } from "@ai-ec/db";
import {
  admitAiProcessing,
  aiRefusalMessage,
  claimJobs,
  completeJob,
  deferJob,
  failJob,
  getDb,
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

/**
 * Claims and processes a batch of pending ai_generate jobs -- what used to arrive as an
 * SQSEvent's Records for a batch-sized Lambda invocation. Whatever triggers this (a Vercel
 * Cron hit, a Supabase database webhook on INSERT) doesn't matter to this function: it just
 * drains whatever's currently claimable, same as the old SQS consumer did per invocation.
 */
export async function handler(): Promise<{ processed: number; failed: number }> {
  const db = getDb();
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

          await db.update(productMaster).set({ status: "ai_generated", updatedAt: new Date() }).where(eq(productMaster.id, product.id));

          await recordAuditLog(db, {
            tenantId: message.tenantId,
            actor: "system:ai-generate-worker",
            action: "ai_listing_generated",
            entityType: "product",
            entityId: product.id,
            after: { needsHumanReview: listing.needsHumanReview, titleEn: listing.titleEn },
          });

          await settleAiCalls(db, admission.reservation, metered.calls, process.env);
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
        const resumeAt = nextAiAdmissionTime(error.reason, new Date());
        await recordSyncError(db, {
          tenantId: message.tenantId,
          channel: "ebay",
          productId: message.productId,
          errorCode: "ai_quota_exceeded",
          errorMessage: error.message,
          payload: { jobId: job.id, reason: error.reason, resumeAt: resumeAt.toISOString() },
        });
        await deferJob(db, job.id, resumeAt, `ai ${error.reason}`);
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
