import { failsForAll, IMPLEMENTED_CHANNELS, type ChannelAdapter, type ChannelType } from "@ai-ec/core";
import { channelListings, listOffboardingCandidates, markTenantMarketplaceOffboarded, type Database } from "@ai-ec/db";
import {
  deleteOAuthConnectionsForTenant,
  getDb,
  getValidAccessToken,
  hasSubrequestBudget,
  listConnectedAccountIds,
  loadImplementedChannelAdapters,
  recordAuditLog,
  recordRepeatedSyncError,
  resolveProductSyncErrors,
  resolveRecoveredSyncErrors,
} from "@ai-ec/lambda-shared";
import { and, eq } from "drizzle-orm";

/**
 * The shop itself. Every BASE item the platform imported has a published "base" listing, but the
 * shop is the seller's own and goes on without this service: nothing on it is ever taken down.
 */
const OWN_SHOP: ChannelType = "base";

/** Fetches one delisting can take: a token refresh, finding the offer, withdrawing it. */
const FETCHES_PER_DELIST = 3;

const DELIST_FAILED = "offboarding_delist_failed";

/**
 * Scheduled (EventBridge) worker: the "offboarding" half of a canceled/canceling tenant's
 * lifecycle (see listWorkerEligibleTenants/tenantSyncCapabilities in @ai-ec/db for the
 * other half -- keeping existing listings safely synced until this runs). Delists every
 * still-published listing this platform put on another marketplace, then, once every one of
 * them is confirmed delisted, revokes this platform's own OAuth connections/tokens for that tenant
 * and marks it marketplace-safe -- at which point listWorkerEligibleTenants stops scheduling
 * any further worker for it at all.
 */
export async function handler(): Promise<void> {
  const db = getDb();

  const adapters = await loadImplementedChannelAdapters();

  const candidates = await listOffboardingCandidates(db);
  for (const tenant of candidates) {
    try {
      await offboardTenant(db, adapters, tenant.id);
    } catch (err) {
      // One shop's failure is not the others': it is a candidate again at the next run.
      console.error(JSON.stringify({ event: "tenant_offboarding_failed", tenantId: tenant.id, error: (err as Error).message }));
    }
  }
}

/**
 * Runs one tenant's offboarding pass. Never partially revokes OAuth or marks a tenant
 * offboarded while any of its listings might still be live -- a listing that fails to
 * delist (a transient API error, an already-expired token) just leaves this tenant a
 * candidate again on the next scheduled run, so nothing is ever silently abandoned.
 * Idempotent and safe to re-run: a listing already `status: "delisted"` is never
 * re-attempted, and deleteOAuthConnectionsForTenant is a no-op once a connection is
 * already gone.
 */
export async function offboardTenant(
  db: Database,
  adapters: Partial<Record<ChannelType, ChannelAdapter>>,
  tenantId: string,
): Promise<void> {
  const stillPublished = await db
    .select()
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.status, "published")));

  let allDelisted = true;
  /** Sites that answer nothing for this shop now (signed out, no calls left): not asked once per listing. */
  const silent = new Set<string>();

  for (const listing of stillPublished) {
    if (listing.channel === OWN_SHOP || silent.has(listing.channel)) continue;
    if (!hasSubrequestBudget(FETCHES_PER_DELIST)) {
      allDelisted = false;
      break; // the rest goes in the next scheduled run
    }
    const adapter = adapters[listing.channel as ChannelType];
    if (!adapter || !listing.externalId) {
      allDelisted = false;
      continue;
    }

    try {
      const [accountId] = await listConnectedAccountIds(db, tenantId, listing.channel);
      if (!accountId) {
        // No live OAuth connection left to delist through. This platform can no longer
        // push anything to this listing either way, so it's no longer a risk this
        // platform is creating -- doesn't block offboarding from completing.
        continue;
      }
      const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
      await adapter.delistProduct(accessToken, listing.externalId);

      await db
        .update(channelListings)
        .set({ status: "delisted", lastError: null, updatedAt: new Date() })
        .where(eq(channelListings.id, listing.id));

      await resolveProductSyncErrors(db, { tenantId, productId: listing.productId, channel: listing.channel, errorCodes: [DELIST_FAILED] });
      await recordAuditLog(db, {
        tenantId,
        actor: "system:tenant-offboarding",
        action: "listing_delisted_offboarding",
        entityType: "product",
        entityId: listing.productId,
        after: { channel: listing.channel, externalId: listing.externalId },
      });
    } catch (err) {
      allDelisted = false;
      const forAll = failsForAll(err);
      if (forAll) silent.add(listing.channel);
      // Tried every hour: the same notice is kept up to date.
      await recordRepeatedSyncError(db, {
        tenantId,
        channel: listing.channel,
        productId: forAll ? null : listing.productId,
        errorCode: DELIST_FAILED,
        errorMessage: (err as Error).message,
      });
    }
  }

  if (!allDelisted) return; // retried on the next scheduled run

  for (const channel of IMPLEMENTED_CHANNELS) {
    await resolveRecoveredSyncErrors(db, { tenantId, channel, errorCode: DELIST_FAILED });
    await deleteOAuthConnectionsForTenant(db, tenantId, channel);
  }

  await markTenantMarketplaceOffboarded(db, tenantId);
  await recordAuditLog(db, {
    tenantId,
    actor: "system:tenant-offboarding",
    action: "tenant_marketplace_offboarded",
    entityType: "tenant",
    entityId: tenantId,
    after: {},
  });
}
