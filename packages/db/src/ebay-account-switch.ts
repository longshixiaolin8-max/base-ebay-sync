import { and, desc, eq, inArray, isNotNull, like, ne, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { auditLog, channelListings, ebayTaxonomyCache, idempotencyKeys, jobs, oauthConnections, tenants } from "./schema.js";

/** Shown on each eBay listing that has to go out again on the newly connected eBay account. */
export const EBAY_ACCOUNT_SWITCH_NOTE =
  "eBay のつなぎ先が変わったので、新しい eBay にはまだ出ていません。確認してから出品してください。";

/** Audit action recorded by each switch; read back to tell the old account's history apart. */
export const EBAY_ACCOUNT_SWITCHED_ACTION = "ebay_account_switched";

export interface EbayAccountSwitchResult {
  /** False when the tenant had no other eBay account: nothing was changed. */
  switched: boolean;
  /** Listings now waiting for the merchant's approval to go out on the new account. */
  listingsToRelist: number;
  /** Queued eBay jobs (publish/update for the old account) that were dropped. */
  jobsDropped: number;
  /** Auto-publish was on and is now off: the merchant turns it on again for the new account. */
  autoPublishStopped: boolean;
}

const NOT_SWITCHED: EbayAccountSwitchResult = { switched: false, listingsToRelist: 0, jobsDropped: 0, autoPublishStopped: false };

/** Cached answers read from eBay itself (categories, item specifics, conditions, market prices). */
const EBAY_ANSWER_KEYS = ["suggest:%", "aspects:%", "aspectspec:%", "conditions:%", "market:%"] as const;

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * The eBay account this tenant was last on, when it has no eBay connection now (the merchant
 * pressed 接続解除 before connecting the new account). From the audit log, which records the
 * account id at every connect and switch. Null when there is none, or a connection exists.
 */
async function lastDisconnectedAccount(tx: Tx, tenantId: string): Promise<string | null> {
  const [current] = await tx
    .select({ id: oauthConnections.id })
    .from(oauthConnections)
    .where(and(eq(oauthConnections.tenantId, tenantId), eq(oauthConnections.channel, "ebay")))
    .limit(1);
  if (current) return null;
  const [last] = await tx
    .select({ entityId: auditLog.entityId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tenantId, tenantId),
        inArray(auditLog.action, ["oauth_connected", EBAY_ACCOUNT_SWITCHED_ACTION]),
        like(auditLog.entityId, "ebay/%"),
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  return last ? last.entityId.slice("ebay/".length) : null;
}

/**
 * Called when a tenant connects an eBay account other than the one(s) it had -- most often the
 * operator moving this service from eBay's Sandbox to the real eBay, where the seller's account
 * id differs. Everything that belongs to the old account would otherwise linger and misfire:
 *   - the old connection (listConnectedAccountIds takes the first row, in no set order);
 *   - listing ids from the old account (an update would aim at an item the new account has
 *     never had), so each eBay listing goes back to "waiting for approval" -- nothing is put
 *     on the new eBay without the merchant confirming it; a delisted one stays delisted;
 *   - the shipping/payment/return policies and the ship-from location (they live in the old
 *     account), so onboarding asks for them again;
 *   - queued publish/update jobs, and the "done once" records of past eBay publishes and
 *     updates, which would otherwise make a re-listing replay the old account's result
 *     instead of listing for real;
 *   - auto-publish: it was agreed to for the old account (often the Sandbox, where nothing is
 *     really sold), so it is turned off, and the merchant agrees again for the new one;
 *   - eBay's cached answers (categories, required item specifics, market prices), which the
 *     Sandbox gives differently. Shared by every shop; they are simply read again.
 * Also applies when the merchant disconnected the old account first.
 * The same account reconnecting changes nothing. Runs in one transaction; safe to repeat.
 */
export async function switchEbayAccount(db: Database, tenantId: string, newAccountId: string): Promise<EbayAccountSwitchResult> {
  return db.transaction(async (tx) => {
    const others = await tx
      .delete(oauthConnections)
      .where(
        and(
          eq(oauthConnections.tenantId, tenantId),
          eq(oauthConnections.channel, "ebay"),
          ne(oauthConnections.externalAccountId, newAccountId),
        ),
      )
      .returning({ externalAccountId: oauthConnections.externalAccountId });
    if (others.length === 0) {
      const last = await lastDisconnectedAccount(tx, tenantId);
      if (last === null || last === newAccountId) return NOT_SWITCHED;
    }

    const now = new Date();
    const cleared = {
      externalId: null,
      publishedAt: null,
      lastSyncedAt: null,
      lastSyncedPriceJpy: null,
      lastSyncedPriceUsdCents: null,
      repricedUsdCents: null,
      repricedForPriceJpy: null,
      repricedAt: null,
      repriceReason: null,
      priceCheckedAt: null,
      pausedReason: null,
      updatedAt: now,
    };
    const relisted = await tx
      .update(channelListings)
      .set({ ...cleared, status: "pending_approval", lastError: EBAY_ACCOUNT_SWITCH_NOTE })
      .where(
        and(
          eq(channelListings.tenantId, tenantId),
          eq(channelListings.channel, "ebay"),
          or(
            inArray(channelListings.status, ["published", "update_pending", "error"]),
            and(eq(channelListings.status, "pending_approval"), isNotNull(channelListings.externalId)),
          ),
        ),
      )
      .returning({ id: channelListings.id });
    await tx
      .update(channelListings)
      .set(cleared)
      .where(
        and(
          eq(channelListings.tenantId, tenantId),
          eq(channelListings.channel, "ebay"),
          eq(channelListings.status, "delisted"),
          isNotNull(channelListings.externalId),
        ),
      );

    const [tenant] = await tx.select({ autoPublish: tenants.autoPublishPolicy }).from(tenants).where(eq(tenants.id, tenantId)).for("update").limit(1);
    const autoPublish = tenant?.autoPublish ?? null;
    const autoPublishStopped = autoPublish?.enabled === true;
    await tx
      .update(tenants)
      .set({
        ebayFulfillmentPolicyId: null,
        ebayPaymentPolicyId: null,
        ebayReturnPolicyId: null,
        ebayLocationKey: null,
        ...(autoPublish && autoPublishStopped ? { autoPublishPolicy: { ...autoPublish, enabled: false, acknowledgedListingFees: false } } : {}),
      })
      .where(eq(tenants.id, tenantId));
    await tx.delete(ebayTaxonomyCache).where(or(...EBAY_ANSWER_KEYS.map((k) => like(ebayTaxonomyCache.key, k))));

    const dropped = await tx
      .delete(jobs)
      .where(and(eq(jobs.type, "ebay_sync"), eq(jobs.status, "pending"), sql`${jobs.payload}->>'tenantId' = ${tenantId}`))
      .returning({ id: jobs.id });

    // Keys are "<tenantId>:ebay_publish:..." / "<tenantId>:ebay_update:..." (buildIdempotencyKey).
    await tx
      .delete(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.tenantId, tenantId),
          or(like(idempotencyKeys.key, `${tenantId}:ebay\\_publish:%`), like(idempotencyKeys.key, `${tenantId}:ebay\\_update:%`)),
        ),
      );

    await tx.insert(auditLog).values({
      tenantId,
      actor: "system:oauth-ebay-callback",
      action: EBAY_ACCOUNT_SWITCHED_ACTION,
      entityType: "oauth_connection",
      entityId: `ebay/${newAccountId}`,
      after: { previousAccounts: Math.max(others.length, 1), listingsToRelist: relisted.length, jobsDropped: dropped.length, autoPublishStopped },
    });

    return { switched: true, listingsToRelist: relisted.length, jobsDropped: dropped.length, autoPublishStopped };
  });
}
