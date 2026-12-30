import { sql } from "drizzle-orm";
import { boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * One row per business using this platform. Every other table's tenant_id column FKs here.
 * The current single real business is the fixed bootstrap row (see BOOTSTRAP_TENANT_ID in
 * tenants.ts) inserted once by the multi-tenant migration, never re-created by app code.
 */
export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** Single flat plan for now (Phase 2 of the SaaS conversion) -- multi-tier pricing and
   *  actual feature/quota enforcement are a later phase, not this column's job. */
  plan: text("plan").notNull().default("standard"),
  /** 'trialing' (created via self-service signup: a card-free free trial until
   *  trialEndsAt) | 'pending_payment' (legacy signup flow: checkout not completed yet) |
   *  'active' | 'past_due' | 'canceled_grace' | 'canceled'. Defaults to 'active' so the
   *  column add itself never touches the existing bootstrap tenant's access -- self-service
   *  signup explicitly overrides this to 'pending_payment' at insert time. */
  status: text("status").notNull().default("active"),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  /** Set only when status transitions to 'canceled_grace': the tenant keeps read-only
   *  (GET-only) access until this instant so it can still export its own data, then the
   *  billing gate treats it the same as 'canceled'. Null otherwise. */
  gracePeriodEndsAt: timestamp("grace_period_ends_at", { withTimezone: true }),
  /** Set only for status 'trialing': the card-free free trial lasts until this instant.
   *  After it, the billing gate blocks everything but the billing routes until the tenant
   *  completes Stripe Checkout (which moves it to 'active'). Null otherwise. */
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  /** The `created` timestamp (as a real Date, not the Stripe unix seconds) of the most
   *  recent Stripe event that was actually applied to this tenant's status/subscription
   *  fields -- an out-of-order-delivery guard: an incoming event older than this is
   *  acknowledged but never applied, so a stale event replayed after a newer one can't
   *  wrongly overwrite the tenant's real current state. Null until the first event lands. */
  lastBillingEventAt: timestamp("last_billing_event_at", { withTimezone: true }),
  /** Set once tenant-offboarding has confirmed every one of this tenant's published
   *  channel_listings has actually been delisted on its marketplace and this platform's own
   *  OAuth connections/tokens for it have been revoked. Null for every status except
   *  'canceled_grace'/'canceled' still winding down -- listWorkerEligibleTenants uses this
   *  (not status alone) to know when it's finally safe to stop scheduling any worker for a
   *  canceled tenant: stopping earlier, before its marketplace listings are confirmed
   *  delisted, would leave a stale live listing that could still oversell with nothing left
   *  syncing its inventory. */
  marketplaceOffboardedAt: timestamp("marketplace_offboarded_at", { withTimezone: true }),
  /**
   * eBay business-policy ids (fulfillment/payment/return) created via
   * POST /admin/ebay/policies during onboarding. All null until that step is run once.
   * Persisting these (rather than only ever returning them to the caller) is what lets
   * onboarding's own "重複して作成される" warning actually be enforced server-side: a
   * second call reuses these instead of blindly creating a second set of policies, and a
   * page reload can tell the step is already done instead of resetting to "not configured".
   */
  ebayFulfillmentPolicyId: text("ebay_fulfillment_policy_id"),
  ebayPaymentPolicyId: text("ebay_payment_policy_id"),
  ebayReturnPolicyId: text("ebay_return_policy_id"),
  /**
   * The eBay merchantLocationKey this tenant's offers publish against, set once
   * POST /admin/ebay/location has either reused an existing eBay-side location or created a
   * new one. Same reasoning as the policy ids above: lets onboarding's status check tell
   * this step is already done without re-asking eBay or re-prompting for an address on
   * every page load.
   */
  ebayLocationKey: text("ebay_location_key"),

  /**
   * 請求・設定 page's テナント情報 card (item added for that redesign). All nullable and
   * purely informational today -- nothing in the sync/pricing/notification pipelines reads
   * timezone/language yet, so setting them has no side effect beyond what the settings page
   * itself displays. contactEmail is shared between "請求先メール" and the notification
   * settings tab's destination address, since this platform has exactly one contact per
   * tenant, not separate billing/ops contacts.
   */
  address: text("address"),
  timezone: text("timezone").default("Asia/Tokyo"),
  language: text("language").default("ja"),
  contactEmail: text("contact_email"),

  /**
   * The Supabase Auth user id (uuid, as a string) created for this tenant's admin login --
   * Supabase's admin API only deletes/looks up a user by this id, not by email, unlike
   * Cognito's AdminDeleteUserCommand which accepted Username=email directly. Set once at
   * account creation (signup's confirmSignup) and never changed afterward.
   */
  authUserId: text("auth_user_id"),

  /**
   * Tenant-wide pricing defaults (価格設定 tab). Null means "use this platform's own
   * hardcoded fallback" (packages/core/src/pricing.ts's DEFAULT_SHIPPING_USD/
   * DEFAULT_TARGET_MARGIN_RATIO) -- these columns exist to let a tenant override that global
   * default, not to replace product_master's own per-product shippingCostUsdCents/
   * targetMarginBasisPoints override, which still takes precedence over both when set.
   */
  defaultShippingCostJpyDomestic: integer("default_shipping_cost_jpy_domestic"),
  defaultShippingCostJpyIntl: integer("default_shipping_cost_jpy_intl"),
  defaultTargetMarginBasisPoints: integer("default_target_margin_basis_points"),

  /**
   * 通知設定 tab. Each key defaults to true (matching the design's toggles-on-by-default) via
   * the application layer, not a DB default -- see resolveNotificationPreferences in
   * tenants.ts. Production-readiness pass: billingNotice now genuinely gates a real SES
   * email (stripe-webhook, on past_due/canceled_grace transitions) -- the other 4 keys
   * (inventoryDiffAlert/aiDraftCompleted/oauthExpiryNotice/importantNotice) are still
   * persisted-but-undelivered, since none of their trigger points exist yet (no periodic
   * OAuth-expiry check, no natural single trigger for aiDraftCompleted, importantNotice is
   * an operator-broadcast tool that doesn't exist). NotificationsTab must keep disclosing
   * that distinction precisely, not blanket-claim everything works or nothing does.
   */
  notificationPreferences: jsonb("notification_preferences").$type<{
    inventoryDiffAlert?: boolean;
    aiDraftCompleted?: boolean;
    billingNotice?: boolean;
    oauthExpiryNotice?: boolean;
    importantNotice?: boolean;
  }>(),

  /**
   * The merchant's prior approval for automatic eBay publishing (V14 §3): enabled flag,
   * listing-fee acknowledgement, price range, daily cap, brand handling. Validated by
   * AutoPublishPolicy in @ai-ec/core. null = never configured = off.
   */
  autoPublishPolicy: jsonb("auto_publish_policy").$type<{
    enabled: boolean;
    acknowledgedListingFees: boolean;
    minPriceJpy: number | null;
    maxPriceJpy: number | null;
    maxPerDay: number;
    allowSellerStatedBrands: boolean;
    estimateRequiredAspects?: boolean;
  }>(),

  /**
   * V15 profit guard: the merchant's confirmed eBay fees, payout FX spread, cost basis,
   * minimum profit and automatic repricing rules. Validated by ProfitPolicy in @ai-ec/core.
   * null = not configured: auto-publish and automatic repricing are held until it is.
   */
  profitPolicy: jsonb("profit_policy").$type<Record<string, unknown>>(),
  /** V17: true = import only the BASE products the merchant picked (product_candidates
   *  pinned), not simply the first ones BASE lists, up to the plan's product limit. */
  productSelectionMode: boolean("product_selection_mode").notNull().default(false),

  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Short-lived email verification challenges for public SaaS signup. No password, company
 * name, payment data, or tenant id is stored here. The six-digit code is HMACed with a
 * Secrets Manager pepper before storage so a database-only compromise cannot recover it.
 * The corresponding SQL migration is generated from this schema by Drizzle Kit.
 */
export const signupVerifications = pgTable("signup_verifications", {
  email: text("email").primaryKey(),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  resendAvailableAt: timestamp("resend_available_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Dedup ledger for inbound webhook deliveries (Stripe today; source is kept generic in
 * case another webhook provider needs the same guard later). A provider's own event id is
 * the key: `INSERT ... ON CONFLICT DO NOTHING` lets a handler tell a genuinely-new
 * delivery from a redelivery of one it already processed (Stripe retries on any non-2xx,
 * and can occasionally redeliver a already-acked event) without needing per-tenant scoping
 * -- unlike `idempotency_keys`, this must work before any tenant has been resolved from the
 * event payload.
 */
/**
 * Inbox pattern (commercial-features hardening round, item #6): "received a webhook
 * delivery" and "the business mutation it describes actually completed" are deliberately
 * NOT the same event here -- status tracks which of those has actually happened, so a
 * crash between claiming a delivery and finishing its mutation leaves a row this platform
 * can still retry, rather than one that's silently mistaken for done.
 *
 * status: "processing" (claimed, mutation in flight -- also this row's very first state;
 * there is no separately-persisted "received but not yet processing" state, since nothing
 * useful happens between claiming a delivery and starting on it) | "completed" (mutation
 * committed) | "failed" (mutation threw; reclaimable). "received" is reserved for a future
 * caller that genuinely needs to persist that lighter pre-processing state -- not written
 * by anything today.
 */
export const processedWebhookEvents = pgTable("processed_webhook_events", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  status: text("status").notNull().default("processing"),
  attempts: integer("attempts").notNull().default(1),
  lastError: text("last_error"),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Product Master — the single source of truth. BASE and eBay listings are both derived
 * from this table; they are never synced with each other directly (see packages/core).
 */
export const productMaster = pgTable(
  "product_master",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    sku: text("sku").notNull(),
    sourceChannel: text("source_channel").notNull(),
  title: text("title").notNull(),
  descriptionJa: text("description_ja").notNull().default(""),
  brand: text("brand"),
  material: text("material"),
  sizeLabel: text("size_label"),
  priceJpy: integer("price_jpy").notNull(),
  images: jsonb("images").notNull().$type<string[]>().default([]),
  /**
   * Measured photo sizes by URL ([width, height], or null when unreadable), so the eBay sync
   * can leave off photos eBay may refuse (under 500px on the longest side) without measuring
   * them again on every stock or price update. Filled by ebay-sync-worker for the current
   * photos only; a BASE photo URL names one file, so a size never goes stale.
   */
  imageSizes: jsonb("image_sizes").$type<Record<string, [number, number] | null>>(),
  status: text("status").notNull().default("draft"),
  contentHash: text("content_hash").notNull(),
  /**
   * Per-product pricing-calculator overrides (item #4 of the third hardening round,
   * "価格の動的整合") -- both null by default, meaning "use the platform-wide default".
   * Deliberately per-product rather than one global setting: a heavy item genuinely costs
   * more to ship than a small one, and a seller may want a slimmer margin on a slow mover.
   */
  shippingCostUsdCents: integer("shipping_cost_usd_cents"),
  /** Basis points, e.g. 3000 = 30.00%. */
  targetMarginBasisPoints: integer("target_margin_basis_points"),
  /**
   * 仕入れ値 (item #3, "売上・利益管理"). Nullable -- a product synced from BASE before this
   * existed, or one whose cost simply hasn't been entered yet, has no cost data at all
   * rather than a misleading 0. `orders.cost_jpy` snapshots this at sale time so a later
   * edit here never retroactively changes an already-computed order's profit.
   */
  costJpy: integer("cost_jpy"),
  /** 仕入日 (item #4, "商品ライフサイクル管理" -- 仕入 stage). Nullable and independent of
   *  createdAt: a product can exist in product_master (synced from BASE) before its
   *  purchase/cost data has been entered by a human. */
  purchasedAt: timestamp("purchased_at", { withTimezone: true }),
  /**
   * eBay item specifics the merchant entered for this product (aspect name -> value), e.g.
   * a required "Main Stone" their BASE text does not state. Applied over every later draft
   * (rules or AI) and at publish. Never written by the BASE import.
   */
  merchantAspects: jsonb("merchant_aspects").notNull().$type<Record<string, string>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // A BASE item id (the source of most SKUs) is only unique within one shop, not globally --
    // two independently-connected tenants' BASE shops can legitimately produce the same sku.
    tenantSkuUnique: uniqueIndex("product_master_tenant_sku_unique").on(t.tenantId, t.sku),
  }),
);

/** AI-generated eBay content, kept separate so re-generation never clobbers the master. */
export const aiListingDraft = pgTable("ai_listing_draft", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  productId: uuid("product_id")
    .notNull()
    .references(() => productMaster.id, { onDelete: "cascade" }),
  /**
   * product_master.content_hash at the moment this draft was generated. If the product's
   * current content_hash no longer matches, BASE has changed title/description/price/images
   * since this draft was written -- the AI-generated title/description/condition/item
   * specifics may no longer describe the real product. The AI mis-listing gate (item #5)
   * checks this before every publish/update and blocks + regenerates rather than pushing a
   * possibly-stale listing to eBay.
   */
  sourceContentHash: text("source_content_hash").notNull(),
  /**
   * product_master.price_jpy at the moment this draft was generated (V14 priority 2). With it,
   * a BASE edit that changed *only* the price is recognizable (the hash of the current text
   * and images at this price equals sourceContentHash): the English text is still accurate,
   * so the change goes to eBay at once, repriced, without waiting for an AI regeneration.
   * Null for drafts written before this column -- those keep the old "any change
   * regenerates" behavior.
   */
  sourcePriceJpy: integer("source_price_jpy"),
  titleEn: text("title_en").notNull(),
  descriptionHtmlEn: text("description_html_en").notNull(),
  categoryCandidates: jsonb("category_candidates").notNull().$type<
    Array<{ ebayCategoryId: string; label: string }>
  >(),
  itemSpecifics: jsonb("item_specifics").notNull().$type<Record<string, string | null>>(),
  seoKeywords: jsonb("seo_keywords").notNull().$type<string[]>().default([]),
  suggestedPriceUsd: integer("suggested_price_usd_cents"),
  /** V15: "merchant" when the merchant set suggestedPriceUsd by hand. Otherwise the price came
   *  from the AI and, once a profit policy exists, is ignored in favour of the formula. */
  priceSetBy: text("price_set_by"),
  /** eBay ConditionEnum value, derived from the source text -- never defaulted to "NEW". */
  condition: text("condition").notNull(),
  confidenceFlags: jsonb("confidence_flags").notNull().$type<Record<string, string>>(),
  needsHumanReview: boolean("needs_human_review").notNull().default(true),
  reviewNotes: jsonb("review_notes").notNull().$type<string[]>().default([]),
  /**
   * Item #7 ("AI運用改善"). Nullable -- a draft generated before this existed has no
   * recorded version. Lets a prompt/model change be correlated against actual sales
   * outcomes (joined through orders on product_id) instead of guessing from dates.
   */
  promptVersion: text("prompt_version"),
  /** What a human admin changed after generation (e.g. {"titleEn": "..."}), captured by the
   *  admin draft-edit endpoint -- the "人間修正値" this item asks to retain. Null until a
   *  human actually edits this specific draft. */
  humanCorrectedFields: jsonb("human_corrected_fields").$type<Record<string, unknown> | null>(),
  /** Free-text internal collaboration note ("作業メモ"), e.g. "追加撮影を依頼済み" -- never
   *  shown to a buyer or sent to eBay, purely for the admin team reviewing this draft.
   *  Nullable: most drafts never get one. */
  internalNotes: text("internal_notes"),
  /**
   * V14.4: who wrote this draft -- "rules" (the rule-based engine, no AI call) or "ai".
   * Null for drafts written before this column, all of which were AI drafts.
   */
  generationSource: text("generation_source"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const channelListings = pgTable(
  "channel_listings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => productMaster.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    externalId: text("external_id"),
    status: text("status").notNull().default("pending"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    /** eBay: why it was refused or waits. BASE, once published: BASE_HIDDEN or BASE_GONE (base-import.ts). */
    lastError: text("last_error"),
    /**
     * The price this platform actually pushed to this channel the last time a sync
     * succeeded. Doubles as the anomaly-detection baseline ("does this new price look sane
     * next to what we last told the channel?") and, for eBay, the auto-rollback target.
     */
    lastSyncedPriceJpy: integer("last_synced_price_jpy"),
    /** V15: the USD price (cents) last pushed to eBay. null = published before V15 (unknown). */
    lastSyncedPriceUsdCents: integer("last_synced_price_usd_cents"),
    /** V15: when the listing first went live (null for listings published before V15). */
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /** V15 automatic repricing: the price decided for the BASE price it was decided at. A BASE
     *  price change makes it stale (the next update prices from the draft/target again). */
    repricedUsdCents: integer("repriced_usd_cents"),
    repricedForPriceJpy: integer("repriced_for_price_jpy"),
    repricedAt: timestamp("repriced_at", { withTimezone: true }),
    repriceReason: text("reprice_reason"),
    /** V15: set while the listing is paused on eBay (quantity 0) because it would sell at a loss. */
    pausedReason: text("paused_reason"),
    /** V15: when the repricing job last evaluated this listing (one check a day). */
    priceCheckedAt: timestamp("price_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    productChannelUnique: uniqueIndex("channel_listings_product_channel_unique").on(
      t.productId,
      t.channel,
    ),
    // computeSyncConfidence (before every eBay publish): this tenant's listings of one
    // channel synced in the trailing window.
    tenantChannelSyncedIdx: index("channel_listings_tenant_channel_synced_idx").on(t.tenantId, t.channel, t.lastSyncedAt),
  }),
);

/** Central inventory truth; `version` is the optimistic lock guarding against double-sell races. */
export const inventoryMaster = pgTable("inventory_master", {
  productId: uuid("product_id")
    .primaryKey()
    .references(() => productMaster.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  quantity: integer("quantity").notNull().default(0),
  version: integer("version").notNull().default(0),
  soldOut: boolean("sold_out").notNull().default(false),
  /**
   * Units of true `quantity` withheld from every secondary (non-source) channel's
   * advertised availability, to shrink — not eliminate — the window where the same last
   * unit could be bought on two channels during sync lag. Never applied to the source
   * channel (BASE), which always reflects true stock; see calculateChannelAvailableQuantity.
   */
  safetyStockBuffer: integer("safety_stock_buffer").notNull().default(0),
  /**
   * BASE's own `modified` timestamp as of the last BASE stock-report we actually applied —
   * the logical clock watermark that lets applyBaseStockReport() reject a stale/out-of-order
   * report (one whose sequence isn't newer than this) instead of blindly trusting it.
   */
  lastBaseSeq: timestamp("last_base_seq", { withTimezone: true }),
  /**
   * Units sold anywhere but BASE (eBay) that have not been written to BASE yet. A BASE stock
   * report is reconciled as `reported - ebaySoldSinceBaseSync` so it does not put those
   * units back; the value goes down only when inventory-sync writes them to BASE
   * (writeSoldElsewhereToBase), never on a report (no column change: same name and type).
   */
  ebaySoldSinceBaseSync: integer("ebay_sold_since_base_sync").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Append-only ledger of every event that has ever changed (or attempted to change)
 * inventory_master.quantity. Two jobs: (1) the logical-clock ordering record -- a report
 * whose `sequenceAt` isn't newer than the channel's current watermark is logged here with
 * applied=false rather than silently dropped, so reversal/duplicate delivery is visible,
 * not just harmless; (2) the source of truth for reconstructInventory() to replay after
 * suspected drift or corruption, rather than trusting the mutable counter alone.
 */
export const inventoryEvents = pgTable("inventory_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  productId: uuid("product_id")
    .notNull()
    .references(() => productMaster.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  eventType: text("event_type").notNull(), // "sale" | "base_stock_report"
  /** Logical clock value: BASE's `modified` ts for a stock report, the order's placed-at
   *  time for a sale. Compared against inventory_master.lastBaseSeq to detect reversal. */
  sequenceAt: timestamp("sequence_at", { withTimezone: true }).notNull(),
  /** Set for "sale" events: units sold in this event. */
  quantityDelta: integer("quantity_delta"),
  /** Set for "base_stock_report" events: BASE's reported absolute stock at sequenceAt --
   *  the raw number BASE reported, BEFORE subtracting ebaySoldSinceBaseSync. Kept as-is for
   *  audit/debugging; reconstructInventory() must NOT replay from this alone (see
   *  reconciledQuantity below). */
  absoluteQuantity: integer("absolute_quantity"),
  /**
   * Set for an *applied* "base_stock_report" event: what inventory_master.quantity was
   * actually set to (absoluteQuantity - ebaySoldConsumed), i.e. the real post-reconciliation
   * value. Added because reconstructInventory() previously replayed from absoluteQuantity
   * directly -- correct for runtime reconciliation (applyBaseStockReport itself always did
   * the subtraction right), but wrong for the durable ledger reconstructInventory() replays
   * from, so a later reconstruction could report a higher-than-actual quantity. Null for a
   * skipped (applied=false) report, and for any row written before this column existed
   * (reconstructInventory() falls back to absoluteQuantity for those legacy rows).
   */
  reconciledQuantity: integer("reconciled_quantity"),
  /** Set alongside reconciledQuantity: how much of inventory_master.ebaySoldSinceBaseSync
   *  was subtracted to produce it (0 if none). Kept for audit/debugging alongside
   *  absoluteQuantity -- reconciledQuantity alone already has this baked in. */
  ebaySoldConsumed: integer("ebay_sold_consumed"),
  /** BASE order id / eBay order id, for correlating with the sale that produced this event. */
  externalEventId: text("external_event_id"),
  applied: boolean("applied").notNull().default(true),
  /** Why an event was recorded but not applied, e.g. "out_of_order". Null when applied. */
  skippedReason: text("skipped_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // computeSyncConfidence: this tenant's events of one channel in the trailing window.
  tenantChannelCreatedIdx: index("inventory_events_tenant_channel_created_idx").on(t.tenantId, t.channel, t.createdAt),
}));

export const syncJobs = pgTable(
  "sync_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    type: text("type").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    productId: uuid("product_id"),
    payload: jsonb("payload").notNull().$type<Record<string, unknown>>(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tenantIdempotencyKeyUnique: uniqueIndex("sync_jobs_tenant_idempotency_key_unique").on(
      t.tenantId,
      t.idempotencyKey,
    ),
  }),
);

export const syncErrors = pgTable("sync_errors", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  jobId: uuid("job_id"),
  channel: text("channel"),
  productId: uuid("product_id"),
  errorCode: text("error_code").notNull(),
  errorMessage: text("error_message").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown> | null>(),
  resolved: boolean("resolved").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // computeSyncConfidence and the channel isolation/throttle checks: this tenant's errors on
  // one channel in a trailing window.
  tenantChannelCreatedIdx: index("sync_errors_tenant_channel_created_idx").on(t.tenantId, t.channel, t.createdAt),
}));

/**
 * tenant_id is nullable here, uniquely among tenant-scoped tables: some rows are genuinely
 * platform-level (e.g. dlq-redrive's queue-wide redrive events, which describe shared
 * infrastructure, not any one tenant's action) rather than attributable to a single tenant.
 */
export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").references(() => tenants.id),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * OAuth tokens are NEVER stored in plaintext here — `encryptedToken` is an AES-256-GCM
 * ciphertext (see services/lambdas/shared/src/crypto.ts) of the access/refresh token plus
 * its scope, decryptable only with the ENCRYPTION_MASTER_KEY env var.
 */
export const oauthConnections = pgTable(
  "oauth_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    channel: text("channel").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    encryptedToken: text("encrypted_token").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // Was (channel, externalAccountId) alone -- BASE's connector defaults externalAccountId
    // to the literal "default" when unset, so two tenants both leaving it unset would
    // otherwise silently overwrite each other's OAuth connection. tenantId makes that safe.
    tenantChannelAccountUnique: uniqueIndex("oauth_connections_tenant_channel_account_unique").on(
      t.tenantId,
      t.channel,
      t.externalAccountId,
    ),
  }),
);

/**
 * Backing store for packages/core's withIdempotency() guard. `key` stays the sole primary
 * key -- every caller is required to fold tenantId into the key string itself (see
 * buildIdempotencyKey), so this column is for filtering/observability, not uniqueness.
 */
export const idempotencyKeys = pgTable("idempotency_keys", {
  key: text("key").primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  status: text("status").notNull(),
  result: jsonb("result"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * Item #1 of the commercial-features round ("正式なOrderモデルを追加"). One row per
 * (channel, external order id, product) -- the same granularity inventory-sync-worker
 * already processes sales at (see processSale/applySale) -- so this sits alongside the
 * existing inventory-truth machinery as a bookkeeping layer, never replacing it: applySale's
 * CAS-based double-sell prevention is untouched, this table only ever records what applySale
 * already decided. `status` is validated against @ai-ec/core's isValidOrderTransition before
 * every write (see @ai-ec/db's transitionOrderStatus).
 *
 * The financial fields are a per-order *snapshot* -- captured once each becomes known,
 * never recomputed from "current" product/channel state later -- so @ai-ec/core's
 * computeOrderProfit() reading them back is deterministic and idempotent: replaying it after
 * a return updates returnAmountUsdCents/status on this same row can only ever replace the
 * previously-reported profit figure, never add a second one on top of it.
 */
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => productMaster.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    externalOrderId: text("external_order_id").notNull(),
    /** eBay's own line-item id within externalOrderId -- required to call eBay's Fulfillment
     *  API (createShippingFulfillment) for this specific line item. Captured at sale-ingestion
     *  time from the Fulfillment getOrders response; null for a BASE sale or any eBay order
     *  synced before this field existed. */
    ebayLineItemId: text("ebay_line_item_id"),
    quantity: integer("quantity").notNull(),
    status: text("status").notNull().default("ORDER_RECEIVED"),

    /** Buyer contact captured at sale-ingestion time -- BASE's own order detail API returns
     *  mail_address/first_name/last_name for the buyer, but eBay's does not expose buyer
     *  email via API at all (its own Fulfillment API notifies the buyer automatically once
     *  tracking is uploaded, so this platform never needs it for an eBay order). Null for
     *  every eBay order, and for a BASE order synced before this field existed. */
    buyerEmail: text("buyer_email"),
    buyerName: text("buyer_name"),

    /** Set once a human enters it while marking this order SHIPPED. */
    trackingNumber: text("tracking_number"),
    /** Free-text carrier identifier as typed by the merchant (e.g. "Japan Post") -- passed
     *  through as-is to eBay's shippingCarrierUsed field rather than mapped against a
     *  hardcoded enum this platform can't verify without a live eBay integration test. */
    shippingCarrierCode: text("shipping_carrier_code"),
    /** Set once createShippingFulfillment has actually succeeded against eBay -- null means
     *  either this isn't an eBay order, no tracking has been entered yet, or the push to eBay
     *  hasn't succeeded yet (see sync_errors for why, if one was attempted). */
    ebayTrackingSyncedAt: timestamp("ebay_tracking_synced_at", { withTimezone: true }),

    /** ISO 3166-1 alpha-2 shipping destination, captured at sale-ingestion time from eBay's
     *  order shipTo address (best-effort -- see SaleEvent.shipToCountryCode). Null for a BASE
     *  order, or an eBay order synced before this field existed or whose shipTo address came
     *  back empty. Used by assessDdpRequirement. */
    shipToCountryCode: text("ship_to_country_code"),
    /** Set once a human has affirmatively confirmed, while marking a DDP-required order
     *  SHIPPED, that it was sent via a DDP (Delivered Duty Paid) shipping method -- this
     *  platform can't verify the shipping method itself, so this is a human attestation kept
     *  as evidence in case eBay later disputes it (see assessDdpRequirement). */
    ddpConfirmedAt: timestamp("ddp_confirmed_at", { withTimezone: true }),

    /** JPY unit cost, snapshotted from product_master.cost_jpy at sale time. */
    costJpy: integer("cost_jpy"),
    /** Set for a BASE sale (JPY-denominated). */
    salePriceJpy: integer("sale_price_jpy"),
    /** Set for an eBay sale (USD-denominated). */
    salePriceUsdCents: integer("sale_price_usd_cents"),
    ebayFeeUsdCents: integer("ebay_fee_usd_cents"),
    paymentFeeUsdCents: integer("payment_fee_usd_cents"),
    shippingCostJpy: integer("shipping_cost_jpy"),
    adSpendUsdCents: integer("ad_spend_usd_cents"),
    fxCostUsdCents: integer("fx_cost_usd_cents"),
    /** Amount refunded to the buyer, set once a return actually completes. */
    returnAmountUsdCents: integer("return_amount_usd_cents"),

    /** 利益確定 lifecycle stage: a human-triggered snapshot of computeOrderProfit()'s output
     *  at finalization time, so later reporting doesn't silently shift underneath a figure
     *  that's already been reported/reconciled elsewhere. Live (non-finalized) profit is
     *  always still computable on demand from the fields above. */
    finalizedNetProfitUsdCents: integer("finalized_net_profit_usd_cents"),
    profitFinalizedAt: timestamp("profit_finalized_at", { withTimezone: true }),

    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    allocatedAt: timestamp("allocated_at", { withTimezone: true }),
    shippedAt: timestamp("shipped_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    returnRequestedAt: timestamp("return_requested_at", { withTimezone: true }),
    returnedAt: timestamp("returned_at", { withTimezone: true }),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    channelExternalOrderProductUnique: uniqueIndex("orders_channel_external_order_product_unique").on(
      t.channel,
      t.externalOrderId,
      t.productId,
    ),
  }),
);

/**
 * Item #6 ("SNS管理"). One row per product. Video creation and posting are recorded here as
 * human-confirmed flags (set via the admin API once someone actually posts), matching this
 * platform's existing pattern of AI producing a draft/suggestion and a human confirming the
 * real-world action (see ai_listing_draft.needsHumanReview) -- there is no video-generation
 * or social-posting API integration in this stack, so this table never claims one.
 */
/**
 * Phase 3 of the SaaS conversion ("plan quota enforcement"). One row per
 * (tenant, metric, calendar month), incremented atomically each time a metered action
 * happens. Only "ai_generation" exists as a metric today (covers the AI listing-draft
 * worker plus admin-api's two synchronous AI actions) -- product-count enforcement
 * doesn't need a counter row of its own since product_master can be counted live.
 */
export const usageCounters = pgTable(
  "usage_counters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    metric: text("metric").notNull(),
    /** UTC first-of-month timestamp identifying the counting period. */
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => ({
    tenantMetricPeriodUnique: uniqueIndex("usage_counters_tenant_metric_period_unique").on(
      t.tenantId,
      t.metric,
      t.periodStart,
    ),
  }),
);

export const snsContent = pgTable("sns_content", {
  productId: uuid("product_id")
    .primaryKey()
    .references(() => productMaster.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  scriptText: text("script_text"),
  scriptPromptVersion: text("script_prompt_version"),
  videoCreated: boolean("video_created").notNull().default(false),
  videoCreatedAt: timestamp("video_created_at", { withTimezone: true }),
  instagramPosted: boolean("instagram_posted").notNull().default(false),
  instagramPostedAt: timestamp("instagram_posted_at", { withTimezone: true }),
  tiktokPosted: boolean("tiktok_posted").notNull().default(false),
  tiktokPostedAt: timestamp("tiktok_posted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Replaces the 5 SQS queue+DLQ pairs (AiGenerate/EbaySync/ShopifySync/InventorySync/
 * EbayPlatformNotificationPoll) now that there's no AWS infra to host them on. `type`
 * plays the role the old queue URL did -- one table, many logical queues, distinguished
 * by this column. Claiming a batch uses `FOR UPDATE SKIP LOCKED` (see packages/db/src/
 * jobs.ts's claimPendingJobs) so two concurrent invocations never process the same row,
 * the same safety property SQS's own visibility timeout provided.
 *
 * No dedupeKey column: the old enqueue()'s dedupeId parameter was already a no-op in
 * production (SQS message deduplication only applies to FIFO queues, and none of the 5
 * queues this replaces were ever FIFO) -- real duplicate-processing protection has always
 * come from each worker's own withIdempotency/idempotency_keys usage, not the transport.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    /** 'pending' | 'processing' | 'completed' | 'dead' (this queue's DLQ equivalent --
     *  attempts reached maxAttempts; see redriveDeadJobs for the operator recovery path). */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    /** Mirrors each old queue's maxReceiveCount (5) before a message moved to its DLQ. */
    maxAttempts: integer("max_attempts").notNull().default(5),
    lastError: text("last_error"),
    /** A pending job isn't claimable until this time -- used for the backoff delay after a
     *  failed attempt (SQS's own fixed visibility timeout played this role before). */
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    typeStatusAvailableAtIdx: index("jobs_type_status_available_at_idx").on(t.type, t.status, t.availableAt),
    /** The fair claim's per-tenant lookups (jobs.ts claimPendingJobs): it walks the
     *  distinct tenants with pending jobs of a type by skip scan, then reads each tenant's
     *  oldest due jobs -- both range scans on this index. Jobs without a tenantId share ''. */
    typeStatusTenantAvailableAtIdx: index("jobs_type_status_tenant_available_at_idx").on(
      t.type,
      t.status,
      sql`coalesce(${t.payload} ->> 'tenantId', '')`,
      t.availableAt,
    ),
  }),
);

/**
 * Memory of the fair job scheduler (jobs.ts claimPendingJobs): how much service each
 * tenant has received from one job type, in virtual time. Claiming n jobs for a tenant
 * advances its `pass` by n / its plan's schedulingWeight, and the tenant with the lowest
 * pass goes first -- so a Business tenant (weight 4) gets four jobs for every one of a
 * Standard tenant, and neither ever waits behind the other's whole backlog. The row with
 * tenant_key '*' is the type's clock: a tenant that comes back after a quiet spell starts
 * at the clock instead of its old, low pass, so it can't take over the queue to "catch up".
 */
export const jobSchedulerState = pgTable(
  "job_scheduler_state",
  {
    jobType: text("job_type").notNull(),
    tenantKey: text("tenant_key").notNull(),
    pass: doublePrecision("pass").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.jobType, t.tenantKey] }),
  }),
);

/**
 * V14.2: external API calls counted per scope and window, to stay inside a provider's
 * quota. BASE allows each shop (user) 5,000 calls an hour (reset at minute 00) and 100,000 a
 * day. scope is e.g. "base:<shop_id>:h" with window_start the hour's start, or
 * "base:<shop_id>:d" with the JST day's start. One upsert per shop and poll, not per call.
 */
export const apiRateCounters = pgTable(
  "api_rate_counters",
  {
    scope: text("scope").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    calls: integer("calls").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.scope, t.windowStart] }),
  }),
);

/**
 * Where a scheduled job's last round stopped (V14.2), so the next tick resumes there instead
 * of starting over: a round too large for one tick's continuations still reaches every
 * tenant, in turn. One row per job, deleted when a round completes.
 */
export const jobCursors = pgTable("job_cursors", {
  job: text("job").primaryKey(),
  cursor: text("cursor").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * V14.4 review queue ("確認待ち"): a product the rule engine could not list from the
 * merchant's own data and AI could not (or may not) complete. One row per product, for the
 * content it was evaluated on; replaced when the product is evaluated again and deleted
 * once a draft exists. Nothing in here is ever published.
 */
export const listingHolds = pgTable(
  "listing_holds",
  {
    productId: uuid("product_id")
      .primaryKey()
      .references(() => productMaster.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    contentHash: text("content_hash").notNull(),
    /** RuleGap codes (packages/core rule-listing.ts). */
    gaps: jsonb("gaps").notNull().$type<string[]>(),
    /** eBay-required aspects no stated fact fills, when that is one of the gaps. */
    missingAspects: jsonb("missing_aspects").notNull().$type<string[]>().default([]),
    /** The eBay category the missing aspects belong to (for offering eBay's values). */
    ebayCategoryId: text("ebay_category_id"),
    /** Why AI did not complete it: "needs_merchant" (a fact only the merchant can give),
     *  "ai_unavailable" (no AI key configured) or "ai_failed". */
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tenantIdx: index("listing_holds_tenant_idx").on(t.tenantId),
  }),
);

/**
 * V14.4: eBay Taxonomy answers (category suggestions for a query, required aspects of a
 * category), shared by every tenant -- the category tree is the same for all sellers -- so
 * the rule engine asks eBay once per query instead of once per product.
 */
/** V15: the latest JPY->USD reference rate (ECB via Frankfurter), read at most every few hours. */
/**
 * V17: BASE products seen but not imported (plan limit reached, or not picked in selection
 * mode). Lets the merchant choose which products use the plan's slots. Written from BASE's
 * list response only -- no extra API calls. A pinned candidate is imported first when a
 * slot is free; the row is removed once imported.
 */
export const productCandidates = pgTable(
  "product_candidates",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    sku: text("sku").notNull(),
    externalId: text("external_id").notNull(),
    title: text("title").notNull(),
    priceJpy: integer("price_jpy").notNull(),
    imageUrl: text("image_url"),
    quantity: integer("quantity").notNull(),
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tenantId, t.sku] }),
  }),
);

export const fxRateCache = pgTable("fx_rate_cache", {
  pair: text("pair").primaryKey(),
  usdPerJpy: doublePrecision("usd_per_jpy").notNull(),
  rateDate: text("rate_date").notNull(),
  source: text("source").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ebayTaxonomyCache = pgTable("ebay_taxonomy_cache", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Platform-wide (not per-tenant) operator settings, one JSON value per key -- V14.1's
 * scaling policy ("scaling_policy": approved budget, bank confirmation, active upgrades).
 * Written only by the operator routes; every change is audit-logged.
 */
export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row per JST day: what the capacity governor measured and decided (V14.1). The day is
 * the idempotency key -- a re-run the same day replaces that day's row, never adds one -- and
 * the history is the forecast's input.
 */
export const scalingSnapshots = pgTable("scaling_snapshots", {
  takenOn: text("taken_on").primaryKey(),
  readings: jsonb("readings").notNull(),
  decision: jsonb("decision").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row per scheduled route (/api/jobs/*, /api/cron/*): when it last succeeded and how it
 * last failed. Proof that the Worker's Cron Trigger is really running each route, readable
 * from the database alone. A success is written at most every 5 minutes per route, so this
 * stays a handful of rows and a few writes an hour (scheduled-runs.ts).
 */
export const scheduledRuns = pgTable("scheduled_runs", {
  route: text("route").primaryKey(),
  lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  lastError: text("last_error"),
  lastDurationMs: integer("last_duration_ms"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * V2 一元管理: one edit of a product from the admin screen (or a change detected on a
 * channel), field by field, with what it was before. `baseContentHash` is the product's
 * content_hash when the edit was made: what BASE was last seen to hold, so applying the edit
 * can refuse to overwrite a newer change made on BASE in the meantime.
 */
export const productChanges = pgTable(
  "product_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => productMaster.id, { onDelete: "cascade" }),
    /** "admin" (edited in this service), "base" or "ebay" (detected on that channel). */
    source: text("source").notNull(),
    actor: text("actor").notNull(),
    fields: jsonb("fields").notNull().$type<Record<string, { before: unknown; after: unknown }>>(),
    baseContentHash: text("base_content_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    productIdx: index("product_changes_product_idx").on(t.tenantId, t.productId, t.createdAt),
  }),
);

/**
 * Where one change has to reach, one row per channel. A channel reaches "applied" once and is
 * never sent again; only "failed" can be retried. "conflict" means the channel had changed
 * since the edit was made, so nothing was overwritten.
 */
export const productChangeTargets = pgTable(
  "product_change_targets",
  {
    changeId: uuid("change_id")
      .notNull()
      .references(() => productChanges.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    productId: uuid("product_id").notNull(),
    channel: text("channel").notNull(),
    /** pending | applied | failed | conflict */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.changeId, t.channel] }),
    productIdx: index("product_change_targets_product_idx").on(t.tenantId, t.productId),
  }),
);

/**
 * V2 写真の並べ替え・削除 on BASE: one reorder of a product's BASE photos, and how far it got.
 * BASE numbers photos 1-20 and does not move later photos up when one is deleted, so the new
 * order is made by copying the photos to be put back (BASE may stop serving a deleted photo),
 * deleting from the last number down to the photos that stay as they are, then adding the
 * copies in order. Each step is read back from BASE, so a reorder cut short resumes where BASE
 * really is. While it runs, the change's BASE target stays pending, which keeps the BASE import
 * from taking in a half-done state.
 */
export const basePhotoReorders = pgTable(
  "base_photo_reorders",
  {
    changeId: uuid("change_id")
      .primaryKey()
      .references(() => productChanges.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => productMaster.id, { onDelete: "cascade" }),
    baseItemId: text("base_item_id").notNull(),
    /** BASE's photos when it started, by number (photo 1 first, no gaps). */
    beforeImages: jsonb("before_images").notNull().$type<string[]>(),
    /** The new order, as places in beforeImages. Photos left out are removed. */
    photoOrder: jsonb("photo_order").notNull().$type<number[]>(),
    /** How many photos at the front are already where they belong and are never touched. */
    keep: integer("keep").notNull(),
    /** Storage paths of the copies of the photos to add back, in the order they go in. */
    copies: jsonb("copies").notNull().$type<string[]>().default([]),
    /** copy | delete | add | done | failed */
    phase: text("phase").notNull().default("copy"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    productIdx: index("base_photo_reorders_product_idx").on(t.tenantId, t.productId),
  }),
);

/**
 * V2 直接出品: a product the seller is listing from this app (spec 2B and 5). Holds what the
 * seller entered and where publishing has got to, so a publish cut short (a closed tab, a
 * BASE error, a Workers limit) resumes where it stopped and never creates the BASE item twice.
 *
 * Photos live in the private storage bucket only until BASE has copied them; then the BASE
 * copies are the product's photos and the stored files are removed (`photos` is emptied).
 */
export const newListings = pgTable(
  "new_listings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    /** draft | publishing | published | failed */
    status: text("status").notNull().default("draft"),
    /** "base" (BASE only) or "both" (BASE, then eBay through the usual draft and checks). */
    target: text("target").notNull().default("both"),
    titleJa: text("title_ja").notNull().default(""),
    descriptionJa: text("description_ja").notNull().default(""),
    conditionKey: text("condition_key"),
    priceJpy: integer("price_jpy"),
    stock: integer("stock").notNull().default(1),
    costJpy: integer("cost_jpy"),
    /** Storage object paths, in the seller's order (photo 1 first). */
    photos: jsonb("photos").notNull().$type<string[]>().default([]),
    /** BASE item id once items/add has answered: from then on the item is never added again. */
    baseItemId: text("base_item_id"),
    /** Photos already given to BASE (items/add_image), in order. */
    imagesAdded: integer("images_added").notNull().default(0),
    productId: uuid("product_id").references(() => productMaster.id, { onDelete: "set null" }),
    /** Add the shop's BASE template (listing_templates) to the description at publish. */
    useTemplate: boolean("use_template").notNull().default(true),
    /**
     * eBay's required item specifics the seller answered on the listing screen (aspect name ->
     * eBay value). Copied to the product (merchant_aspects) when it is created, so the eBay
     * draft is complete from the start instead of waiting in 確認待ち.
     */
    ebayAspects: jsonb("ebay_aspects").notNull().$type<Record<string, string>>().default({}),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tenantIdx: index("new_listings_tenant_idx").on(t.tenantId, t.updatedAt),
  }),
);

/**
 * V2 専用テンプレート (spec 6): the shop's own fixed text (shipping, payment, care notes) added
 * to every description. One per channel ("base" in Japanese, "ebay" in English) and, for
 * eBay, optionally one per eBay category ("" is the shop's general one). The BASE template is
 * added when a product is listed from this app; the eBay one when a listing is sent to eBay
 * (publish or update), so the draft the seller reviews stays the item's own text.
 */
export const listingTemplates = pgTable(
  "listing_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    /** "base" | "ebay" */
    channel: text("channel").notNull(),
    /** eBay category id the template is for; "" for all categories (and always "" for BASE). */
    ebayCategoryId: text("ebay_category_id").notNull().default(""),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    scopeUnique: uniqueIndex("listing_templates_scope_unique").on(t.tenantId, t.channel, t.ebayCategoryId),
  }),
);
