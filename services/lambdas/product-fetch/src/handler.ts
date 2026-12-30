import { BaseAdapter } from "@ai-ec/adapter-base";
import { baseSideEdit, type ChannelType, draftFreshness, type ExternalProduct, getPlanLimits, otherChannels, pickTemplate } from "@ai-ec/core";
import {
  aiListingDraft,
  type ApplyBaseStockReportResult,
  applyBaseStockReport,
  channelListings,
  clearListingHold,
  closeJobErrors,
  countManagedProducts,
  getTenantBillingStatus,
  inventoryMaster,
  isChannelIsolated,
  isRefusedRow,
  listWorkerEligibleTenants,
  productMaster,
  syncJobs,
  tenantSyncCapabilities,
  type Database,
  forgetGoneCandidates,
  getImportSelection,
  type ImportSelection,
  recordProductCandidates,
  removeProductCandidates,
  hasPendingChange,
  recordChangeFromBase,
  baseItemContentHash,
  baseItemsToLeaveAlone,
  insertImportedBaseProduct,
  lockProductQuota,
  applyJapaneseEdit,
  listingHolds,
  listListingTemplates,
  recordBaseVisibility,
} from "@ai-ec/db";
import {
  baseQuotaScope,
  emitChannelIsolatedMetric,
  enqueue,
  getAppCredentials,
  getDb,
  getQueueUrls,
  getValidAccessToken,
  hasSubrequestBudget,
  listConnectedAccountIds,
  recordAuditLog,
  recordSitePause,
  recordSyncError,
  resolveRecoveredSyncErrors,
  runResumableJob,
  runWithApiQuota,
  type BaseAppCredentials,
  type QuotaGrant,
  resolveOutdatedPhotoErrors,
} from "@ai-ec/lambda-shared";
import { and, desc, eq, inArray, like } from "drizzle-orm";
import { closeLeftOut, reportLeftOut } from "./limit-notice.js";
import { LIST_IMAGE_SLOTS, listKey, storedListKey } from "./list-key.js";
import { reportLiveVariations } from "./live-variations.js";
import { markGoneFromBase, reportDeletedOnBase, reportHiddenOnBase } from "./off-base.js";
import { openUnreadProducts, UnreadProducts } from "./unread-products.js";

/** What `db.transaction` hands to its callback. */
type PageTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Structural subset of Database a Drizzle transaction's `tx` handle also satisfies --
 *  mirrors InventoryWriteDb in packages/db/src/inventory.ts's own Phase-4 outbox helper. */
type OutboxTxDb = { insert: Database["insert"]; select: Database["select"] };

type OutboxJobType = "ai_generate" | `${ChannelType}_update`;
// Found by Codex review: this used to be hardcoded to exactly ["ai_generate", "ebay_update"],
// so a BASE-side stock or content change (restock, price/title edit) never reached Shopify
// once it became a real channel -- only a sale event (inventory-sync-worker's own
// applySaleWithOutbox/dispatchPhaseB fan-out) pushed to it. Built from otherChannels("base")
// so a 5th channel picks this up with zero edits, same as that fan-out already does.
const OUTBOX_JOB_TYPES: OutboxJobType[] = ["ai_generate", ...otherChannels("base").map((c) => `${c}_update` as const)];

type SyncJobRow = typeof syncJobs.$inferSelect;

/**
 * Transactional Outbox insert: writes the pending-dispatch row in the SAME transaction as
 * the product_master change it describes, so the two can never commit independently. This
 * is the actual fix for the dual-write bug this file used to have -- a DB commit succeeding
 * while the SQS enqueue that was supposed to follow it silently failed (or the whole
 * process crashed between the two) used to mean AI generation / eBay re-sync never happened
 * for that change, with no record anywhere that anything was missed. Now the enqueue is a
 * separate step (dispatchPendingOutboxJobs below) that only ever runs after this commits,
 * and its own failure updates just this row's status -- it can never take the product
 * change down with it, and it can always be retried on the next poll.
 *
 * idempotencyKey doubles as this row's own dedup guard, via sync_jobs' existing unique
 * (tenantId, idempotencyKey) index -- two overlapping invocations (or a retried
 * transaction) that land on the same key can never create two jobs for the same real-world
 * change.
 */
async function insertOutboxJob(
  tx: OutboxTxDb,
  tenantId: string,
  type: OutboxJobType,
  idempotencyKey: string,
  productId: string,
  payload: Record<string, unknown>,
): Promise<SyncJobRow> {
  const [inserted] = await tx
    .insert(syncJobs)
    .values({ tenantId, type, idempotencyKey, productId, payload, status: "pending" })
    .onConflictDoNothing({ target: [syncJobs.tenantId, syncJobs.idempotencyKey] })
    .returning();

  if (inserted) return inserted as SyncJobRow;

  const [existing] = await tx
    .select()
    .from(syncJobs)
    .where(and(eq(syncJobs.tenantId, tenantId), eq(syncJobs.idempotencyKey, idempotencyKey)))
    .limit(1);
  // Can only be missing if we lost a race with a concurrent DELETE of the row we just
  // conflicted with -- this table is never deleted from, so this is unreachable in practice.
  return existing as SyncJobRow;
}

/** Shared by both upsertProduct branches that may need to enqueue a `${channel}_update` job:
 *  only push to a listing a human has already approved & published -- a still-pending draft
 *  is left alone, matching the pending-approval flow's own ownership of that listing. */
async function isListingPublished(tx: OutboxTxDb, productId: string, channel: ChannelType): Promise<boolean> {
  const [listing] = await tx
    .select()
    .from(channelListings)
    .where(and(eq(channelListings.productId, productId), eq(channelListings.channel, channel)))
    .limit(1);
  return listing?.status === "published";
}

/**
 * A BASE stock-only change (restock, manual adjustment, or a sellout BASE never reports as
 * an "order") never touches contentHash, so upsertProduct's normal content-update path --
 * the one place that would otherwise enqueue a `${channel}_update` job -- never runs for it.
 * Left unfixed, an already-published listing on another channel keeps advertising stale
 * (possibly oversold) quantity indefinitely, until some unrelated field happens to change
 * too. This is the stock-only counterpart to that path: no product_master row changed, so
 * there's nothing to keep atomic with the outbox insert (a plain single-statement insert is
 * already atomic on its own), and the idempotency key is keyed on BASE's own sequenceAt
 * rather than contentHash -- contentHash is identical across every stock-only change by
 * definition, so reusing the content-update path's key shape here would make every change
 * after the first silently collide with (and never re-fire past) that first job.
 *
 * Known residual gap: this runs as a separate call right after applyBaseStockReport's own
 * commit, not inside the same transaction (applyBaseStockReport's CAS retry loop isn't
 * transaction-aware). A crash/timeout landing exactly between the two would leave the new
 * quantity reconciled in inventory_master but never propagated to the other channels, and --
 * unlike the out-of-order detection this same sequenceAt also drives -- there's no automatic
 * retry for it: the next poll of an unchanged BASE state reports the same sequenceAt and is
 * correctly treated as a no-op, not a reason to re-attempt this. Narrower than the bug this
 * function fixes (requires a crash in a specific few-millisecond window, not "any two stock
 * changes with no content edit between them"), and self-heals the moment any other field
 * changes.
 */
async function propagateStockOnlyChangeToOtherChannels(
  db: Database,
  tenantId: string,
  productId: string,
  sequenceAt: Date,
): Promise<void> {
  for (const channel of otherChannels("base")) {
    if (!(await isListingPublished(db, productId, channel))) continue;

    await insertOutboxJob(
      db,
      tenantId,
      `${channel}_update`,
      `${tenantId}:${channel}-update:${productId}:stock:${sequenceAt.getTime()}`,
      productId,
      { type: `${channel}_update`, tenantId, productId },
    );
  }
}

type ProductContent = Pick<typeof productMaster.$inferSelect, "title" | "descriptionJa" | "priceJpy" | "images" | "contentHash">;

/**
 * The seller changed a product on BASE's own screen (decision 179). One that is on eBay has its
 * English seen to by its update; for one waiting for approval, or held for missing information,
 * nothing was asked for, and its English went on saying the old thing. It is written again from
 * the new text and waits for the seller's approval, also while auto-publish is on.
 */
async function rewriteEnglishAfterBaseEdit(
  tx: Database,
  tenantId: string,
  product: { id: string; status: string } & ProductContent,
  after: ProductContent,
  changedAt: Date,
): Promise<void> {
  const sameText = product.title === after.title && product.descriptionJa === after.descriptionJa && JSON.stringify(product.images) === JSON.stringify(after.images);
  if (sameText || product.status === "archived" || (await isListingPublished(tx, product.id, "ebay"))) return;
  const [draft] = await tx.select().from(aiListingDraft).where(eq(aiListingDraft.productId, product.id)).orderBy(desc(aiListingDraft.createdAt)).limit(1);
  const [hold] = await tx.select({ id: listingHolds.productId }).from(listingHolds).where(eq(listingHolds.productId, product.id)).limit(1);
  if (draft && draftFreshness(draft, after) !== "stale") {
    // Put back to the text the English was made from: what was missing was another text's.
    if (hold) await clearListingHold(tx, product.id);
    return;
  }
  // Never drafted: the first draft is still to come, and reads what is current then.
  if (!draft && !hold) return;
  const retry = `base:${changedAt.getTime()}`;
  await insertOutboxJob(tx, tenantId, "ai_generate", `${tenantId}:ai-generate:${product.id}:${after.contentHash}:${retry}`, product.id, {
    type: "ai_generate",
    tenantId,
    productId: product.id,
    retry,
    reviewFirst: true,
  });
}

function queueUrlForJobType(queues: ReturnType<typeof getQueueUrls>, type: string): string | null {
  if (type === "ai_generate") return queues.aiGenerate;
  if (type === "ebay_update") return queues.ebaySync;
  if (type === "shopify_update") return queues.shopifySync;
  return null;
}

function channelForJobType(type: string): string {
  if (type === "ai_generate") return "base";
  return type.replace(/_update$/, "");
}

/**
 * The dispatcher half of the Transactional Outbox: reads every pending (or
 * previously-failed) product-fetch outbox job for a tenant and attempts to actually send it
 * to SQS. Deliberately its own pass, decoupled from insertOutboxJob/upsertProduct -- an
 * enqueue failure here never touches the product_master row that already committed; it only
 * ever updates this job's own status, leaving it "failed" (never silently dropped) so the
 * *next* poll cycle's call to this same function picks it back up and retries. Runs across
 * every not-yet-completed job for the tenant, not just ones created this cycle, so a job
 * that failed to dispatch on a previous run is retried here too.
 */
export async function dispatchPendingOutboxJobs(
  db: Database,
  queues: ReturnType<typeof getQueueUrls>,
  tenantId: string,
): Promise<void> {
  const jobs = await db
    .select()
    .from(syncJobs)
    .where(and(eq(syncJobs.tenantId, tenantId), inArray(syncJobs.type, OUTBOX_JOB_TYPES), inArray(syncJobs.status, ["pending", "failed"])));

  // BASE and eBay are independent channels: a BASE-only seller (no eBay connected) uses the
  // app without eBay at all. Their imported products' eBay drafts stay pending here -- no
  // draft is built, no AI is spent -- and go out on the first poll after eBay is connected.
  const needsEbay = jobs.some((j) => j.type === "ai_generate");
  const ebayConnected = needsEbay ? (await listConnectedAccountIds(db, tenantId, "ebay")).length > 0 : false;

  for (const job of jobs) {
    const queueUrl = queueUrlForJobType(queues, job.type);
    if (!queueUrl) continue;
    if (job.type === "ai_generate" && !ebayConnected) continue;

    try {
      await enqueue(queueUrl, job.payload, job.idempotencyKey);
      await db.update(syncJobs).set({ status: "completed", updatedAt: new Date() }).where(eq(syncJobs.id, job.id));
      if (job.attempts > 0) {
        // A leftover notice is no reason to queue the work again.
        await closeJobErrors(db, tenantId, job.id, "product_fetch_dispatch_failed").catch((err: unknown) => console.error("recovered errors", (err as Error).message));
      }
    } catch (err) {
      await db
        .update(syncJobs)
        .set({ status: "failed", attempts: job.attempts + 1, updatedAt: new Date() })
        .where(eq(syncJobs.id, job.id));
      await recordSyncError(db, {
        tenantId,
        jobId: job.id,
        channel: channelForJobType(job.type),
        productId: job.productId,
        errorCode: "product_fetch_dispatch_failed",
        errorMessage: (err as Error).message,
        payload: { jobType: job.type, attempts: job.attempts + 1 },
      });
    }
  }
}

/**
 * Scheduled poller: pulls BASE's product catalog into the Product Master. BASE is always the
 * origin for product data -- this lambda only ever creates/updates product_master rows
 * sourced from BASE, never the reverse.
 *
 * Fetch cost (docs/commerce-os/CAPACITY-WORKERS.md, "product-fetch"): per BASE shop and cycle,
 * ceil(N / 100) list pages plus one detail call per product that is new or changed AND whose
 * list entry may be missing images (5+ image slots filled). Before, every product's detail
 * was fetched every cycle -- N + ceil(N / 100) calls -- which on Workers Free (50 fetches per
 * invocation) stopped the import for everyone once all tenants together had ~45 products.
 *
 * Work that does not fit one invocation's subrequest budget is handed on: the handler
 * returns `next`, a cursor (tenant, shop, page offset), and is called again with it as
 * `after` in a new invocation (apps/admin/worker.ts). Each call makes progress -- it only
 * starts a page when the list call and at least one detail call fit -- so a catalog of any
 * size finishes in a bounded number of calls.
 */
export async function handler(opts: { after?: string } = {}): Promise<{ next?: string }> {
  const db = getDb();
  verifySlot = currentVerifySlot(new Date());
  return runResumableJob(db, "product-fetch", opts.after, (after) => pollAll(db, after));
}

async function pollAll(db: Database, after: string | undefined): Promise<{ next?: string }> {
  const queues = getQueueUrls();
  const resume = parseProductFetchCursor(after);
  const tenants = [...(await listWorkerEligibleTenants(db))].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const tenant of tenants) {
    if (resume && tenant.id < resume.tenantId) continue;
    const startAt = resume && tenant.id === resume.tenantId ? resume : { accountIndex: 0, offset: 0 };
    if (!hasSubrequestBudget(MIN_FETCHES_TO_START_TENANT)) {
      return { next: formatProductFetchCursor({ tenantId: tenant.id, accountIndex: startAt.accountIndex, offset: startAt.offset }) };
    }
    const { onboardNewProducts } = tenantSyncCapabilities(tenant);
    const stoppedAt = await pollTenant(db, queues, tenant.id, onboardNewProducts, startAt);
    if (stoppedAt) return { next: formatProductFetchCursor({ tenantId: tenant.id, ...stoppedAt }) };
  }
  // Every shop's photos are current now: "photos too small" errors they no longer bear out
  // (and the same message left on the eBay listing) are closed, every 15 minutes, without
  // waiting for someone to open the error list (decision 95). Database only, no fetch.
  try {
    await resolveOutdatedPhotoErrors(db, null);
  } catch (err) {
    console.error("outdated photo errors", err);
  }
  return {};
}

/**
 * Daily verification (V14.2). Change detection trusts BASE's `modified` and the first 5
 * listed images; a change BASE made without moving `modified` (images 6-20, say) would
 * otherwise never be seen. So each product is also re-read from its detail once a day: the
 * day is cut into VERIFY_SLOTS_PER_DAY cycles of 15 minutes, a product's slot is a stable
 * hash of its SKU, and in its slot it is fetched and reconciled as if changed. That costs
 * N / 96 detail calls per cycle (15.6 for 1,500 products), only for products whose list
 * entry may be cut off: one with fewer than 5 images is complete in the list already.
 */
export const VERIFY_SLOTS_PER_DAY = 96;
let verifySlot = -1;

export function currentVerifySlot(now: Date): number {
  return Math.floor(now.getTime() / (15 * 60_000)) % VERIFY_SLOTS_PER_DAY;
}

/** Stable slot of a SKU (FNV-1a). */
export function verifySlotOf(sku: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < sku.length; i++) {
    h ^= sku.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % VERIFY_SLOTS_PER_DAY;
}

/** Token refresh + one list page + one detail call: the least that guarantees progress. */
const MIN_FETCHES_TO_START_TENANT = 3;
/** One list page + one detail call. */
const MIN_FETCHES_TO_START_PAGE = 2;

export interface ProductFetchCursor {
  tenantId: string;
  /** Index into the tenant's connected BASE shops (listConnectedAccountIds order). */
  accountIndex: number;
  /** BASE list offset of the page to resume at. */
  offset: number;
}

export function formatProductFetchCursor(c: ProductFetchCursor): string {
  return `${c.tenantId}|${c.accountIndex}|${c.offset}`;
}

export function parseProductFetchCursor(raw: string | undefined): ProductFetchCursor | undefined {
  if (!raw) return undefined;
  const [tenantId, accountIndex, offset] = raw.split("|");
  const a = Number(accountIndex);
  const o = Number(offset);
  if (!tenantId || !Number.isInteger(a) || a < 0 || !Number.isInteger(o) || o < 0) return undefined;
  return { tenantId, accountIndex: a, offset: o };
}

/** Where a tenant's poll stopped for lack of budget, or undefined when it finished. */
type StoppedAt = { accountIndex: number; offset: number } | undefined;

async function pollTenant(
  db: Database,
  queues: ReturnType<typeof getQueueUrls>,
  tenantId: string,
  canOnboardNewProducts: boolean,
  startAt: { accountIndex: number; offset: number } = { accountIndex: 0, offset: 0 },
): Promise<StoppedAt> {
  // Item A of the third hardening round ("チャネル障害時の隔離モード"), superseding item #4
  // of the second round ("チャネル別レート制御") -- isChannelIsolated() composes that same
  // 429/5xx signal and also reacts to a real authentication failure (an expired token with
  // no refresh token, or no OAuth connection at all), which never resolves itself by
  // retrying. Skipping this cycle's poll is the effective-frequency-reduction that's
  // actually safe to do from inside the function itself.
  const isolation = await isChannelIsolated(db, tenantId, "base");
  if (isolation.isolated) {
    emitChannelIsolatedMetric("base");
    await recordSitePause(db, {
      tenantId,
      actor: "system:product-fetch",
      action: "channel_isolated_skip",
      entityType: "channel",
      entityId: "base",
      after: { reasons: isolation.reasons },
    });
    return undefined;
  }

  let stoppedAt: StoppedAt;
  try {
    // Accounts first: a tenant with no BASE shop connected has nothing to fetch, and must
    // not need BASE's app credentials at all -- otherwise, before the operator has entered
    // them, every tenant wrote a product_fetch_failed row every cycle (seen in production
    // on 2026-12-09, 4 rows/hour for one tenant), and those rows also count towards
    // isChannelIsolated and the sync-confidence score. The outbox pass below still runs.
    const accountIds = await listConnectedAccountIds(db, tenantId, "base");
    const adapter = accountIds.length > 0
      ? new BaseAdapter(await getAppCredentials<BaseAppCredentials>("base"))
      : undefined;
    // New products the plan still has room for. A product that cannot be imported (limit
    // reached, or the tenant may not onboard new products) needs no detail call: its list
    // entry goes to upsertProducts as-is, which skips and reports it (product_quota_exceeded).
    const room = { newProducts: 0 };
    // V17: in selection mode only the products the merchant picked are imported.
    let selection: ImportSelection = { selective: false, pinned: new Set() };
    if (adapter && canOnboardNewProducts) {
      const billing = await getTenantBillingStatus(db, tenantId);
      const limit = getPlanLimits(billing?.plan ?? "standard").maxProducts;
      room.newProducts = Math.max(0, limit - (await countManagedProducts(db, tenantId)));
      if (room.newProducts > 0) selection = await getImportSelection(db, tenantId);
    }
    for (let accountIndex = startAt.accountIndex; adapter && accountIndex < accountIds.length; accountIndex++) {
      const accountId = accountIds[accountIndex]!;
      const fromOffset = accountIndex === startAt.accountIndex ? startAt.offset : 0;
      // BASE allows 5,000 calls an hour and 100,000 a day per shop. Catalog import is
      // background work: it stops at its share, leaving the rest for sales detection and
      // stock pushes, and a shop whose share is spent waits for the window to reset (the
      // next cycle starts it again from the first page; unchanged pages cost one call).
      const run = await runWithApiQuota(
        db,
        baseQuotaScope(accountId),
        (grant) => pollShop(db, tenantId, adapter, accountId, fromOffset, grant, canOnboardNewProducts, room, selection, accountIds.length === 1),
        { minCalls: MIN_FETCHES_TO_START_TENANT },
      );
      if (run.ran && run.value !== undefined) {
        stoppedAt = { accountIndex, offset: run.value };
        break;
      }
    }

    // Separate dispatcher pass -- see dispatchPendingOutboxJobs' own comment. Covers this
    // tenant's whole backlog of not-yet-completed jobs, not just ones this cycle created, so
    // a job that failed to dispatch on an earlier poll gets retried here too.
    await dispatchPendingOutboxJobs(db, queues, tenantId);
    // The notice that products were left out goes when that is no longer so.
    if (adapter) await pollDeps.closeLeftOut(db, tenantId, room.newProducts > 0).catch((err: unknown) => console.error("left-out notice", (err as Error).message));
    // This run went through: earlier whole-run failures (a timeout, a setting since fixed) are over.
    await resolveRecoveredSyncErrors(db, { tenantId, channel: "base", errorCode: "product_fetch_failed" });
  } catch (err) {
    // Previously an unhandled failure here (e.g. a broken BASE token) would just abort the
    // whole invocation with no channel-tagged record of why -- invisible to
    // isChannelIsolated/computeSyncConfidence, which only ever read sync_errors.
    await recordSyncError(db, {
      tenantId,
      channel: "base",
      productId: null,
      errorCode: "product_fetch_failed",
      errorMessage: (err as Error).message,
    });
    return undefined;
  }
  return stoppedAt;
}

/**
 * Imports one BASE shop's catalog from `offset`. Returns the offset to resume at when the
 * invocation's fetch budget ran out, or undefined when the shop is done for this cycle
 * (finished, or its API quota share is spent).
 */
async function pollShop(
  db: Database,
  tenantId: string,
  adapter: BaseAdapter,
  accountId: string,
  offset: number,
  grant: QuotaGrant,
  canOnboardNewProducts: boolean,
  room: { newProducts: number },
  selection: ImportSelection,
  onlyShop: boolean,
): Promise<number | undefined> {
  const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
  let cursor: string | undefined = offset > 0 ? String(offset) : undefined;
  // Every item of the shop, when its whole list is read in this one go; a list cut in two says nothing of what is missing.
  const listed = offset === 0 && onlyShop ? new Set<string>() : null;
  const unread = new UnreadProducts(await pollDeps.openUnreadProducts(db, tenantId), new Date());
  const saveUnread = () => unread.save(db, tenantId, stockFromList);
  do {
    if (grant.remaining() < MIN_FETCHES_TO_START_PAGE) return undefined;
    if (!hasSubrequestBudget(MIN_FETCHES_TO_START_PAGE)) return offset;
    const { items, nextCursor } = await adapter.listProducts(accessToken, { cursor });
    for (const item of items) listed?.add(item.externalId);
    const known = await loadKnownProducts(db, tenantId, items.map((i) => skuOf(i.externalId)));
    // Items that are the BASE listing of a product of this service's own (listed from here to
    // each site directly) or that a listing is still making: not products of their own, so
    // not worth a detail call every cycle. The import's own check (insertNewProducts) stays.
    const unknown = items.filter((i) => !known.has(skuOf(i.externalId)));
    const notOurs = unknown.length > 0 ? await baseItemsToLeaveAlone(db, tenantId, unknown) : new Set<string>();
    // Their BASE listings are still read from this list (no extra call): a change the seller
    // made on BASE itself comes into this service.
    const refused = new Map<ExternalProduct, string>();
    await pollDeps.reconcileAppBaseItems(db, tenantId, items.filter((i) => notOurs.has(i.externalId)), (item, productId) => refused.set(item, productId));
    // Only a notice to the seller: the import goes on without it.
    try {
      await pollDeps.reportLiveVariations(db, tenantId, items);
    } catch (err) {
      console.error("live variations check failed", { tenantId, error: err instanceof Error ? err.message.slice(0, 300) : String(err) });
    }
    await pollDeps.recordBaseVisibility(db, tenantId, items).catch((err: unknown) => console.error("BASE visibility", (err as Error).message));
    await pollDeps.reportHiddenOnBase(db, tenantId, items).catch((err: unknown) => console.error("hidden on BASE notice", (err as Error).message));
    const page: ExternalProduct[] = [];
    let stop: "budget" | "quota" | { error: unknown } | undefined;
    for (const item of items) {
      if (notOurs.has(item.externalId)) {
        unread.done(item.externalId);
        continue;
      }
      const sku = skuOf(item.externalId);
      // One that failed before is read whatever the list says: its stock alone may be what is current here.
      const decision = resolveListedItem(item, known.get(sku), verifySlotOf(sku) === verifySlot || unread.has(item.externalId));
      if (decision.kind !== "fetch_detail") {
        if (unread.has(item.externalId)) unread.done(item.externalId);
        if (decision.kind === "use") page.push(decision.item);
        continue;
      }
      const isNew = !known.has(skuOf(item.externalId));
      if (isNew && (room.newProducts <= 0 || (selection.selective && !selection.pinned.has(sku)))) {
        if (unread.has(item.externalId)) unread.done(item.externalId);
        page.push(item);
        continue;
      }
      if (unread.passOver(item)) continue;
      if (grant.remaining() < 1) {
        stop = "quota";
        break;
      }
      if (!hasSubrequestBudget(1)) {
        stop = "budget";
        break;
      }
      // BASE's list response may hold only the first 5 image slots while the detail
      // has all 20, so a changed or new product with 5+ listed images needs its detail.
      try {
        page.push((await adapter.getProduct(accessToken, item.externalId)) ?? item);
      } catch (error) {
        // The daily look at an unchanged product: nothing of it is missing here.
        const tell = resolveListedItem(item, known.get(sku)).kind !== "unchanged";
        if (!unread.fail(item, error, tell)) continue;
        stop = { error };
        break;
      }
      unread.done(item.externalId);
      if (isNew) room.newProducts -= 1;
    }
    for (const item of await pollDeps.upsertProducts(db, tenantId, page, canOnboardNewProducts)) unread.unsaved(item);
    for (const [item, productId] of refused) unread.unsaved(item, productId);
    await saveUnread();
    if (typeof stop === "object") throw stop.error;
    // Same page again next call: the items just upserted now read as unchanged.
    if (stop === "budget") return offset;
    if (stop === "quota") return undefined;
    cursor = nextCursor;
    offset = nextCursor ? Number(nextCursor) : offset;
  } while (cursor);
  if (listed) {
    unread.gone(listed);
    await saveUnread();
    const ask = async (id: string) => (grant.remaining() < 1 || !hasSubrequestBudget(1) ? undefined : adapter.getProduct(accessToken, id));
    await pollDeps.markGoneFromBase(db, tenantId, listed, ask).catch((err: unknown) => console.error("gone from BASE", (err as Error).message));
    await pollDeps.reportDeletedOnBase(db, tenantId, listed, ask).catch((err: unknown) => console.error("deleted on BASE notice", (err as Error).message));
    await pollDeps.forgetGoneCandidates(db, tenantId, listed).catch((err: unknown) => console.error("gone candidates", (err as Error).message));
  }
  return undefined;
}

/** A product whose details cannot be read: its stock is in the list, and the other sites must hear of it. */
async function stockFromList(db: Database, tenantId: string, productId: string, item: ExternalProduct): Promise<void> {
  if ((await applyBaseStockReport(db, tenantId, productId, item.quantity, item.updatedAt)).applied) await propagateStockOnlyChangeToOtherChannels(db, tenantId, productId, item.updatedAt);
}

/** Seam for the poll-level tests, which check fetch planning without a database. */
export const pollDeps = {
  openUnreadProducts: (...args: Parameters<typeof openUnreadProducts>) => openUnreadProducts(...args),
  upsertProducts: (...args: Parameters<typeof upsertProducts>) => upsertProducts(...args),
  reconcileAppBaseItems: (...args: Parameters<typeof reconcileAppBaseItems>) => reconcileAppBaseItems(...args),
  reportLiveVariations: (...args: Parameters<typeof reportLiveVariations>) => reportLiveVariations(...args),
  recordBaseVisibility: (...args: Parameters<typeof recordBaseVisibility>) => recordBaseVisibility(...args),
  markGoneFromBase: (...args: Parameters<typeof markGoneFromBase>) => markGoneFromBase(...args),
  reportHiddenOnBase: (...args: Parameters<typeof reportHiddenOnBase>) => reportHiddenOnBase(...args),
  reportDeletedOnBase: (...args: Parameters<typeof reportDeletedOnBase>) => reportDeletedOnBase(...args),
  forgetGoneCandidates: (...args: Parameters<typeof forgetGoneCandidates>) => forgetGoneCandidates(...args),
  closeLeftOut: (...args: Parameters<typeof closeLeftOut>) => closeLeftOut(...args),
};

/**
 * 独立直接出品: a product of this service's own (made here, sent to BASE directly) whose BASE
 * item the seller then changed on BASE itself. The change comes into this service -- the
 * product, its history ("BASE で変更") and its eBay listing -- and is never written back to
 * BASE, so nothing goes round in a loop. Read from the list BASE already returned: no extra
 * API call.
 *
 * Safe against stale reads: only a BASE item newer than this service's last write of the
 * product counts (an older read must not put back what an edit made here replaced), and an
 * edit being written to BASE right now is waited for. Title, description and price only:
 * stock goes through the sales and stock paths, photos are not compared (the list holds 5).
 */
export async function reconcileAppBaseItems(
  db: Database,
  tenantId: string,
  items: ExternalProduct[],
  /** A change the database would not hold (a price past any limit): the other products go on. */
  refused: (item: ExternalProduct, productId: string) => void = () => undefined,
): Promise<number> {
  if (items.length === 0) return 0;
  const rows = await db
    .select({ externalId: channelListings.externalId, product: productMaster })
    .from(channelListings)
    .innerJoin(productMaster, eq(productMaster.id, channelListings.productId))
    .where(
      and(
        eq(channelListings.tenantId, tenantId),
        eq(channelListings.channel, "base"),
        eq(channelListings.status, "published"),
        inArray(
          channelListings.externalId,
          items.map((i) => i.externalId),
        ),
        eq(productMaster.tenantId, tenantId),
        eq(productMaster.sourceChannel, "ebay"),
        like(productMaster.sku, "app-%"),
      ),
    );
  if (rows.length === 0) return 0;
  const template = pickTemplate(await listListingTemplates(db, tenantId, "base"), null)?.body ?? null;
  let changed = 0;
  for (const { externalId, product } of rows) {
    const item = items.find((i) => i.externalId === externalId);
    if (!item || item.updatedAt.getTime() <= product.updatedAt.getTime()) continue;
    const edit = baseSideEdit(product, item, template);
    if (!edit) continue;
    if (await hasPendingChange(db, tenantId, product.id, "base")) continue;
    const before = { title: product.title, descriptionJa: product.descriptionJa, priceJpy: product.priceJpy };
    const takeIn = db.transaction(async (tx) => {
      const hash = await applyJapaneseEdit(tx, tenantId, product.id, edit);
      await recordChangeFromBase(tx, {
        tenantId,
        productId: product.id,
        before,
        after: {
          title: edit.titleJa ?? product.title,
          descriptionJa: edit.descriptionJa ?? product.descriptionJa,
          priceJpy: edit.priceJpy ?? product.priceJpy,
        },
        baseContentHash: hash,
      });
      for (const channel of otherChannels("base")) {
        if (!(await isListingPublished(tx, product.id, channel))) continue;
        await insertOutboxJob(tx, tenantId, `${channel}_update`, `${tenantId}:${channel}-update:${product.id}:${hash}:${item.updatedAt.getTime()}`, product.id, {
          type: `${channel}_update`,
          tenantId,
          productId: product.id,
        });
      }
      const after = { title: edit.titleJa ?? product.title, descriptionJa: edit.descriptionJa ?? product.descriptionJa, priceJpy: edit.priceJpy ?? product.priceJpy, images: product.images, contentHash: hash };
      await rewriteEnglishAfterBaseEdit(tx as unknown as Database, tenantId, product, after, item.updatedAt);
    });
    try {
      await takeIn;
    } catch (err) {
      if (!isRefusedRow(err)) throw err;
      refused(item, product.id);
      continue;
    }
    changed += 1;
  }
  return changed;
}

function skuOf(externalId: string): string {
  return `base-${externalId}`;
}

/** What this platform already holds for a BASE product, to judge a list entry without
 *  fetching its detail. */
export interface KnownProduct {
  contentHash: string;
  /** The stored title, text, price and first five photos (see list-key.ts). */
  listKey: string;
  /** BASE `modified` of the last state applied (inventory_master.last_base_seq). */
  lastBaseSeq: Date | null;
}

async function loadKnownProducts(db: Database, tenantId: string, skus: string[]): Promise<Map<string, KnownProduct>> {
  const known = new Map<string, KnownProduct>();
  if (skus.length === 0) return known;
  const rows = await db
    .select({
      sku: productMaster.sku,
      contentHash: productMaster.contentHash,
      listKey: storedListKey(),
      lastBaseSeq: inventoryMaster.lastBaseSeq,
    })
    .from(productMaster)
    .leftJoin(inventoryMaster, eq(inventoryMaster.productId, productMaster.id))
    .where(and(eq(productMaster.tenantId, tenantId), inArray(productMaster.sku, skus)));
  for (const row of rows) {
    known.set(row.sku, {
      contentHash: row.contentHash ?? "",
      listKey: row.listKey,
      lastBaseSeq: row.lastBaseSeq ?? null,
    });
  }
  return known;
}

export type ListedItemDecision =
  /** Nothing changed since the last applied state: no fetch, no DB write. */
  | { kind: "unchanged" }
  /** The list entry is enough as given. */
  | { kind: "use"; item: ExternalProduct }
  /** New or changed, and the list may be missing images: fetch the detail. */
  | { kind: "fetch_detail" };

/**
 * Decides, from a list entry and what is stored, whether the product needs its detail call.
 *
 * - Fewer than LIST_IMAGE_SLOTS images listed: the list entry holds every image, so it is
 *   complete. No detail call, whatever changed.
 * - Otherwise the list may be cut off at 5. If BASE's `modified` equals the last state this
 *   platform applied and everything the list shows is what is stored (list-key.ts), nothing
 *   has changed.
 * - Anything else (new product, newer `modified`, different text or first images) fetches the
 *   detail.
 * - `verify` (the product's daily slot) fetches the detail of a known product whose list
 *   entry may be cut off, whatever the list says.
 *
 * "unchanged" skips applyBaseStockReport and upsertKnownProduct, which would both find the
 * state they already hold.
 */
export function resolveListedItem(item: ExternalProduct, known: KnownProduct | undefined, verify = false): ListedItemDecision {
  const maybeCutOff = item.images.length >= LIST_IMAGE_SLOTS;
  if (verify && known && maybeCutOff) return { kind: "fetch_detail" };
  const sameState = known?.lastBaseSeq != null && item.updatedAt.getTime() === known.lastBaseSeq.getTime();
  if (known && sameState && (hashOf(item) === known.contentHash || (item.images.length === LIST_IMAGE_SLOTS && listKey(item) === known.listKey))) {
    return { kind: "unchanged" };
  }
  return maybeCutOff ? { kind: "fetch_detail" } : { kind: "use", item };
}

function hashOf(item: ExternalProduct): string {
  return baseItemContentHash(item);
}

/** A BASE product this platform doesn't have yet, waiting for insertNewProducts. */
interface NewProduct {
  item: ExternalProduct;
  sku: string;
  hash: string;
}

/**
 * Upserts one page of BASE products. Products already known are reconciled one by one, as
 * before. New ones are collected and created together by insertNewProducts: one plan-limit
 * count per page instead of one per product. Counting the tenant's managed products per new
 * product made a large first import slow down as the catalog grew (232 -> 136 products/s
 * from 1,000 to 10,000 products in the pipeline E2E).
 *
 * Returns the ones the database would not hold (decision 264): one of them used to stop every
 * other product of the shop, stock included, at every run.
 */
export async function upsertProducts(
  db: Database,
  tenantId: string,
  items: ExternalProduct[],
  canOnboardNewProducts: boolean,
): Promise<ExternalProduct[]> {
  const refused: ExternalProduct[] = [];
  const newProducts: NewProduct[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let pending: NewProduct | null;
    try {
      pending = await upsertKnownProduct(db, tenantId, item);
    } catch (err) {
      if (!isRefusedRow(err)) throw err;
      refused.push(item);
      continue;
    }
    // The same BASE item twice in one page would otherwise be inserted twice.
    if (pending && !seen.has(pending.sku)) {
      seen.add(pending.sku);
      newProducts.push(pending);
    }
  }
  // Tenant lifecycle (past_due/canceled_grace/canceled-not-yet-offboarded): this platform
  // must not keep growing a lapsed or canceling tenant's footprint on either marketplace,
  // even though its *existing* listings above still get their stock reconciled to avoid an
  // oversell. A brand-new BASE product simply isn't onboarded while this is false -- it's
  // re-evaluated fresh on every poll, so it picks up automatically the moment the tenant is
  // active again, with no separate backfill/reconciliation step needed.
  if (!canOnboardNewProducts || newProducts.length === 0) return refused;
  try {
    await insertNewProducts(db, tenantId, newProducts, null);
  } catch (err) {
    if (!isRefusedRow(err)) throw err;
    // The page went back as a whole. Once more, each product kept apart from the others.
    await insertNewProducts(db, tenantId, newProducts, refused);
  }
  return refused;
}

/** One product: the same path as a one-item page. */
export async function upsertProduct(
  db: Database,
  tenantId: string,
  item: ExternalProduct,
  canOnboardNewProducts: boolean,
): Promise<void> {
  await upsertProducts(db, tenantId, [item], canOnboardNewProducts);
}

/** Reconciles a product this platform already has. Returns the product instead when it's
 *  new, for insertNewProducts. */
async function upsertKnownProduct(db: Database, tenantId: string, item: ExternalProduct): Promise<NewProduct | null> {
  const sku = skuOf(item.externalId);
  const hash = hashOf(item);

  const [existing] = await db
    .select()
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.sku, sku)))
    .limit(1);

  let stockReport: ApplyBaseStockReportResult | undefined;
  if (existing) {
    // contentHash covers title/description/price/images only, not stock -- a poll where
    // *only* BASE's stock number changed (a restock, or a manual adjustment BASE never
    // reports as an "order") would otherwise never reach inventory_master at all. Always
    // reconcile the reported stock; applyBaseStockReport itself is the no-op guard when
    // nothing has actually changed on BASE (its out-of-order check on item.updatedAt).
    stockReport = await applyBaseStockReport(db, tenantId, existing.id, item.quantity, item.updatedAt);
  }

  if (existing && existing.contentHash === hash) {
    // A stock-only change (contentHash doesn't cover quantity) just got written to
    // inventory_master above, but nothing below this point would otherwise ever enqueue a
    // `${channel}_update` job for it -- an already-published listing on another channel
    // would then keep advertising stale (possibly oversold) quantity until some unrelated
    // field happened to change too. Only do this when the report was actually applied (a
    // real, new BASE state), never for an out-of-order/unchanged report that didn't move
    // the needle.
    if (stockReport?.applied) {
      await propagateStockOnlyChangeToOtherChannels(db, tenantId, existing.id, item.updatedAt);
    }
    return null; // no other field changed since last import
  }

  // V2 一元管理: an edit from the admin screen is being written to BASE right now. This read may
  // predate it, so it must not put the old text or price back; the next poll reads the result.
  if (existing && (await hasPendingChange(db, tenantId, existing.id, "base"))) return null;

  if (existing) {
    // The product-row update and the `${channel}_update` outbox rows it may need to enqueue
    // commit in the same transaction -- see insertOutboxJob's own comment on why that
    // atomicity is the actual fix here: a DB update succeeding while the follow-up enqueue
    // silently fails used to mean this edit never reached that channel, with no trace that
    // anything was missed.
    const before = { title: existing.title, descriptionJa: existing.descriptionJa, priceJpy: existing.priceJpy };
    const write = db.transaction(async (tx) => {
      await tx
        .update(productMaster)
        .set({
          title: item.title,
          descriptionJa: item.descriptionHtml,
          priceJpy: item.priceJpy,
          images: item.images,
          contentHash: hash,
          updatedAt: new Date(),
        })
        .where(eq(productMaster.id, existing.id));
      // V2 履歴: the seller changed the item on BASE. Kept in the product's history (and
      // undoable from this service); an edit made here never shows up as one, because it
      // already updated the record to what BASE now reports.
      await recordChangeFromBase(tx, {
        tenantId,
        productId: existing.id,
        before,
        after: { title: item.title, descriptionJa: item.descriptionHtml, priceJpy: item.priceJpy },
        baseContentHash: hash,
      });

      for (const channel of otherChannels("base")) {
        if (!(await isListingPublished(tx, existing.id, channel))) continue;
        // With BASE's own time of the change: a price put back is a change to send too.
        await insertOutboxJob(tx, tenantId, `${channel}_update`, `${tenantId}:${channel}-update:${existing.id}:${hash}:${item.updatedAt.getTime()}`, existing.id, {
          type: `${channel}_update`,
          tenantId,
          productId: existing.id,
        });
      }
      const after = { title: item.title, descriptionJa: item.descriptionHtml, priceJpy: item.priceJpy, images: item.images, contentHash: hash };
      await rewriteEnglishAfterBaseEdit(tx as unknown as Database, tenantId, existing, after, item.updatedAt);
    });
    try {
      await write;
    } catch (err) {
      // The text could not be kept, the stock was: the other sites must hear of it.
      if (isRefusedRow(err) && stockReport?.applied) await propagateStockOnlyChangeToOtherChannels(db, tenantId, existing.id, item.updatedAt);
      throw err;
    }
    return null;
  }

  return { item, sku, hash };
}

/**
 * Creates a page of new products, up to the plan's product limit. With `refused`, each one is
 * written apart from the others (two more round trips each) and those the database will not
 * hold are put there; without it, one such product takes the whole page back and throws.
 */
async function insertNewProducts(db: Database, tenantId: string, page: NewProduct[], refused: ExternalProduct[] | null): Promise<void> {
  // Phase 3 of the SaaS conversion ("plan quota enforcement"). Only gates *new*
  // product creation -- a tenant already over quota keeps full visibility into (and
  // sync of) every product it already has via the `existing` branch above.
  //
  // The quota check and the insert used to be two separate round-trips
  // (count then a plain insert), which is a real TOCTOU race: two
  // overlapping invocations for the same tenant (e.g. a slow poll still running when
  // the next scheduled tick fires) could both read the same pre-insert count, both
  // pass the "under limit" check, and both insert -- breaching the quota. Wrapping the
  // count-check and the insert in one transaction, serialized per-tenant by a
  // transaction-scoped advisory lock, makes the second invocation always see the
  // first's committed insert before it re-reads the count.
  const billing = await getTenantBillingStatus(db, tenantId);
  const limit = getPlanLimits(billing?.plan ?? "standard").maxProducts;

  //
  // Batched per page: the lock, one count and every insert of the page commit together, so
  // the guarantee is unchanged (a concurrent poll waits on the lock and then counts this
  // page's committed inserts) at one count per page. If any insert fails, the whole page
  // rolls back and is retried on the next poll -- nothing half-created is left behind.
  const result = await db.transaction(async (tx) => {
    const apart = async <T>(item: ExternalProduct, write: (tx: PageTx) => Promise<T>): Promise<T | null> => {
      try {
        return await tx.transaction(write);
      } catch (err) {
        if (!isRefusedRow(err)) throw err;
        refused!.push(item);
        return null;
      }
    };
    await lockProductQuota(tx, tenantId);

    // An item listed on BASE from this app is the listing's to finish (it knows whether the
    // seller wanted eBay too); one that became a product since this poll read the list is done.
    const leaveAlone = await baseItemsToLeaveAlone(tx, tenantId, page.map((p) => p.item));
    const newProducts = page.filter((p) => !leaveAlone.has(p.item.externalId));

    const currentCount = await countManagedProducts(tx, tenantId);
    const room = Math.max(0, limit - currentCount);
    // V17: picked (pinned) products first; in selection mode, only those.
    const selection = await getImportSelection(tx, tenantId);
    const eligible = selection.selective
      ? newProducts.filter((p) => selection.pinned.has(p.sku))
      : [...newProducts].sort((a, b) => Number(selection.pinned.has(b.sku)) - Number(selection.pinned.has(a.sku)));
    const admitted = eligible.slice(0, room);
    const admittedSkus = new Set(admitted.map((p) => p.sku));
    const notAdmitted = newProducts.filter((p) => !admittedSkus.has(p.sku));
    const created: Array<{ productId: string; sku: string; title: string }> = [];

    for (const { item, sku, hash } of admitted) {
      // Same as a product the seller lists on BASE from the app (@ai-ec/db base-import);
      // the eBay draft job waits in the outbox for dispatchPendingOutboxJobs.
      const create = (t: PageTx) => insertImportedBaseProduct(t, tenantId, item, { ebayDraft: true, hash });
      const newProductId = refused ? await apart(item, create) : await create(tx);
      if (newProductId === null) continue;
      created.push({ productId: newProductId, sku, title: item.title });
    }

    await removeProductCandidates(tx, tenantId, [...admittedSkus]);
    const candidateOf = ({ item, sku }: NewProduct) => ({
      sku,
      externalId: item.externalId,
      title: item.title,
      priceJpy: item.priceJpy,
      imageUrl: item.images[0] ?? null,
      quantity: item.quantity,
    });
    if (refused) for (const p of notAdmitted) await apart(p.item, (t) => recordProductCandidates(t, tenantId, [candidateOf(p)]));
    else await recordProductCandidates(tx, tenantId, notAdmitted.map(candidateOf));
    // Not picked in selection mode is the merchant's choice, not a limit problem.
    const leftOut = notAdmitted.filter((p) => !selection.selective || selection.pinned.has(p.sku));
    return { created, currentCount, skipped: leftOut.map((p) => p.sku) };
  });

  // Only a notice to the seller: what was imported stays, and is recorded below.
  await reportLeftOut(db, tenantId, { skus: result.skipped, currentCount: result.currentCount, limit }).catch((err: unknown) =>
    console.error("left-out notice", (err as Error).message),
  );

  // BASE登録 lifecycle stage (commercial-features round, item #4). This is the first
  // moment this platform ever knows about the product -- 仕入 (cost/purchase date) is a
  // separate, human-entered stage (see admin-api's purchase-info endpoint), since BASE's
  // own API has no concept of acquisition cost.
  for (const { productId, sku, title } of result.created) {
    await recordAuditLog(db, {
      tenantId,
      actor: "system:product-fetch",
      action: "product_listed_base",
      entityType: "product",
      entityId: productId,
      after: { sku, title },
    });
  }
}
