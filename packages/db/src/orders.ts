import {
  assessDdpRequirement,
  computeOrderProfit,
  isPriceMissing,
  countsAsSale,
  isValidOrderTransition,
  UNSHIPPED_ORDER_STATUSES,
  jpyToUsdCents,
  type OrderProfitInputs,
  type OrderProfitResult,
  OrderStatus as OrderStatusSchema,
  type OrderStatus,
} from "@ai-ec/core";
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { Database } from "./client.js";
import { closeSettledDoubleSales } from "./double-sales.js";
import { NotFoundError } from "./not-found.js";
import { orders, syncErrors } from "./schema.js";

export type OrderRow = typeof orders.$inferSelect;

/**
 * What a figure about sales needs of an order: select(profitColumns), not select(). The figures
 * read months of orders at a time, and the rest (the buyer's name and mail address, the parcel,
 * eleven dates) is most of a row (decision 247).
 */
export const profitColumns = {
  id: orders.id,
  productId: orders.productId,
  channel: orders.channel,
  status: orders.status,
  quantity: orders.quantity,
  placedAt: orders.placedAt,
  returnRequestedAt: orders.returnRequestedAt,
  costJpy: orders.costJpy,
  salePriceJpy: orders.salePriceJpy,
  salePriceUsdCents: orders.salePriceUsdCents,
  ebayFeeUsdCents: orders.ebayFeeUsdCents,
  paymentFeeUsdCents: orders.paymentFeeUsdCents,
  shippingCostJpy: orders.shippingCostJpy,
  adSpendUsdCents: orders.adSpendUsdCents,
  fxCostUsdCents: orders.fxCostUsdCents,
  returnAmountUsdCents: orders.returnAmountUsdCents,
  finalizedNetProfitUsdCents: orders.finalizedNetProfitUsdCents,
  profitFinalizedAt: orders.profitFinalizedAt,
};
export type ProfitOrder = Pick<OrderRow, keyof typeof profitColumns>;

export class InvalidOrderTransitionError extends Error {
  constructor(from: OrderStatus, to: OrderStatus) {
    super(`Cannot transition order from ${from} to ${to}`);
    this.name = "InvalidOrderTransitionError";
  }
}

/** Thrown by transitionOrderStatus when moving a DDP-required order (see assessDdpRequirement,
 *  @ai-ec/core) to SHIPPED without options.ddpConfirmed -- the admin-api route maps this to a
 *  400 carrying reasonJa, rather than letting the transition (and an un-DDP'd shipment) through
 *  silently. */
export class DdpConfirmationRequiredError extends Error {
  constructor(readonly reasonJa: string) {
    super("DDP compliance confirmation is required before marking this order SHIPPED");
    this.name = "DdpConfirmationRequiredError";
  }
}

/** Thrown by transitionOrderStatus when the order's status changed between this call's read
 *  and its write (e.g. two admins acting on the same order at once) -- the update's WHERE
 *  clause only matches the row still sitting at the status this call validated against, so a
 *  concurrent transition makes it match zero rows instead of silently clobbering whatever the
 *  other call just wrote. The admin-api route maps this to a 409 so the caller can refetch and
 *  retry, rather than the second write winning by coincidence of commit order. */
/** 利益確定 of an order whose sale price is not known: it would save its costs as a loss. */
export class OrderPriceUnknownError extends Error {
  constructor(public readonly orderId: string) {
    super(`order ${orderId} has no sale price`);
    this.name = "OrderPriceUnknownError";
  }
}

export class OrderStatusConflictError extends Error {
  constructor(orderId: string, expectedStatus: OrderStatus) {
    super(`Order ${orderId} was no longer in status ${expectedStatus} -- it changed concurrently`);
    this.name = "OrderStatusConflictError";
  }
}

/** The subset of TransitionOrderStatusOptions.extra that feeds computeOrderProfit -- shared so
 *  admin-api's request-body whitelist and this module's own finalized-profit invalidation (see
 *  transitionOrderStatus) can never drift apart into two different ideas of "profit-affecting". */
export const PROFIT_AFFECTING_EXTRA_KEYS = [
  "returnAmountUsdCents",
  "ebayFeeUsdCents",
  "paymentFeeUsdCents",
  "shippingCostJpy",
  "adSpendUsdCents",
  "fxCostUsdCents",
] as const;

export interface UpsertOrderReceivedInput {
  tenantId: string;
  productId: string;
  channel: string;
  externalOrderId: string;
  quantity: number;
  placedAt: Date;
  /** Snapshot of product_master.cost_jpy at sale time -- callers look this up themselves so
   *  this function stays a single-table write, matching this codebase's no-join style. */
  costJpy?: number | null;
  salePriceJpy?: number | null;
  salePriceUsdCents?: number | null;
  /** eBay's own line-item id, needed later to call createShippingFulfillment -- see
   *  @ai-ec/core's SaleEvent.externalLineItemId. Undefined/null for a BASE sale. */
  ebayLineItemId?: string | null;
  /** See @ai-ec/core's SaleEvent.buyerEmail/buyerName -- only ever set for a BASE sale. */
  buyerEmail?: string | null;
  buyerName?: string | null;
  /** See @ai-ec/core's SaleEvent.shipToCountryCode -- best-effort, only ever attempted for an
   *  eBay sale, and may still be null/undefined even then. */
  shipToCountryCode?: string | null;
}

/**
 * Item #1 of the commercial-features round ("正式なOrderモデルを追加"). Idempotent on
 * (channel, external_order_id, product_id) -- a duplicate delivery of the same sale event
 * (the same real-world case applySale's CAS/withIdempotency already guard against) is a
 * no-op here too, and never overwrites an order that has already progressed past
 * ORDER_RECEIVED. This is a bookkeeping record alongside applySale, never a replacement for
 * it -- callers call both, and this one is never allowed to block or fail the caller's own
 * inventory-critical path (see inventory-sync-worker's processSale).
 */
export async function upsertOrderReceived(db: Database, input: UpsertOrderReceivedInput): Promise<OrderRow> {
  await db
    .insert(orders)
    .values({
      tenantId: input.tenantId,
      productId: input.productId,
      channel: input.channel,
      externalOrderId: input.externalOrderId,
      quantity: input.quantity,
      status: "ORDER_RECEIVED",
      placedAt: input.placedAt,
      costJpy: input.costJpy ?? null,
      salePriceJpy: input.salePriceJpy ?? null,
      salePriceUsdCents: input.salePriceUsdCents ?? null,
      ebayLineItemId: input.ebayLineItemId ?? null,
      buyerEmail: input.buyerEmail ?? null,
      buyerName: input.buyerName ?? null,
      shipToCountryCode: input.shipToCountryCode ?? null,
    })
    .onConflictDoNothing({ target: [orders.channel, orders.externalOrderId, orders.productId] });

  const [row] = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.tenantId, input.tenantId),
        eq(orders.channel, input.channel),
        eq(orders.externalOrderId, input.externalOrderId),
        eq(orders.productId, input.productId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new Error(`orders row missing immediately after upsert for ${input.channel}/${input.externalOrderId}/${input.productId}`);
  }
  return row;
}

function statusTimestampPatch(status: OrderStatus, now: Date): Partial<typeof orders.$inferInsert> {
  switch (status) {
    case "PAID":
      return { paidAt: now };
    case "ALLOCATED":
      return { allocatedAt: now };
    case "SHIPPED":
      return { shippedAt: now };
    case "DELIVERED":
      return { deliveredAt: now };
    case "CANCELLED":
      return { cancelledAt: now };
    case "RETURN_REQUESTED":
      return { returnRequestedAt: now };
    case "RETURNED":
      return { returnedAt: now };
    case "REFUNDED":
      return { refundedAt: now };
    default:
      return {};
  }
}

export interface TransitionOrderStatusOptions {
  /** Extra financial fields that become known exactly at this transition, e.g.
   *  returnAmountUsdCents when moving to RETURNED, or shippingCostJpy when moving to SHIPPED. */
  extra?: Partial<
    Pick<
      typeof orders.$inferInsert,
      | "returnAmountUsdCents"
      | "ebayFeeUsdCents"
      | "paymentFeeUsdCents"
      | "shippingCostJpy"
      | "adSpendUsdCents"
      | "fxCostUsdCents"
      | "trackingNumber"
      | "shippingCarrierCode"
    >
  >;
  /** A human's affirmative confirmation (checkbox) that a DDP-required order was shipped via a
   *  DDP shipping method -- see assessDdpRequirement/DdpConfirmationRequiredError. Ignored for
   *  any transition other than SHIPPED, and for an order that doesn't require it. */
  ddpConfirmed?: boolean;
  /**
   * The seller already sent it on BASE or eBay itself, which is where this was read (decision
   * 154). There is nothing left to ask about how it was sent, and eBay needs no tracking number
   * from here; no duty confirmation is recorded, because nobody gave one.
   */
  shippedOnMarketplace?: { at?: Date };
}

/**
 * Status changes come from the seller (admin-api's order routes) or from what BASE and eBay say
 * happened there (lambda-shared's applyOrderStates), never from a guess -- and are always validated against @ai-ec/core's isValidOrderTransition first,
 * so a client can't force an illegal jump (e.g. straight to SHIPPED) or resurrect a terminal
 * order by calling this directly.
 */
export async function transitionOrderStatus(
  db: Database,
  tenantId: string,
  orderId: string,
  toStatus: OrderStatus,
  options: TransitionOrderStatusOptions = {},
): Promise<OrderRow> {
  const [current] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
    .limit(1);
  if (!current) throw new NotFoundError("order", orderId);

  const fromStatus = current.status as OrderStatus;
  if (!isValidOrderTransition(fromStatus, toStatus)) {
    throw new InvalidOrderTransitionError(fromStatus, toStatus);
  }

  // See assessDdpRequirement (@ai-ec/core) and DdpConfirmationRequiredError's own doc comment.
  // Gated here (using the `current` row already fetched above) rather than as a separate query
  // in the admin-api route, so the check and the write happen against the same row and in one
  // round trip.
  let justConfirmedDdp = false;
  if (toStatus === "SHIPPED" && !current.ddpConfirmedAt && !options.shippedOnMarketplace) {
    const ddp = assessDdpRequirement({
      channel: current.channel,
      shipToCountryCode: current.shipToCountryCode,
      salePriceUsdCents: current.salePriceUsdCents,
      quantity: current.quantity,
      placedAt: current.placedAt,
    });
    if (ddp.status === "required") {
      if (!options.ddpConfirmed) throw new DdpConfirmationRequiredError(ddp.reasonJa);
      justConfirmedDdp = true;
    }
  }

  // A financial field changing on an order whose profit snapshot was already finalized (e.g. a
  // return amount arriving at RETURNED, or an admin correcting a fee after the fact) makes that
  // snapshot wrong the instant this writes -- every reader that trusts profitFinalizedAt as
  // ground truth (dashboard/analytics/ops KPIs) would otherwise keep serving the pre-return
  // number forever, since nothing else ever re-finalizes on its own. Clearing it here falls
  // back those readers to the live (correct) computation until a human re-finalizes, which
  // matches finalizeOrderProfit's own doc comment ("an admin corrects a fee ... then
  // re-finalizes") -- this is the invalidation that comment assumed already existed.
  const extraTouchesProfitFields =
    !!options.extra && PROFIT_AFFECTING_EXTRA_KEYS.some((key) => key in (options.extra as Record<string, unknown>));
  // Cancelled or refunded: the settled profit is no longer the order's.
  const invalidatesFinalizedProfit =
    Boolean(current.profitFinalizedAt) && (extraTouchesProfitFields || toStatus === "CANCELLED" || toStatus === "REFUNDED");

  const now = new Date();
  const [updated] = await db
    .update(orders)
    .set({
      ...statusTimestampPatch(toStatus, now),
      ...options.extra,
      // status is applied last and unconditionally -- options.extra is caller-supplied and
      // only loosely typed at the call site (see admin-api's own extra-key whitelist), so this
      // guarantees the state machine's validated toStatus always wins even if extra somehow
      // carried a stray "status" key, rather than letting a spread ordering accident silently
      // resurrect or corrupt an order's status.
      status: toStatus,
      ...(justConfirmedDdp ? { ddpConfirmedAt: now } : {}),
      ...(toStatus === "SHIPPED" && options.shippedOnMarketplace
        ? { shippedAt: options.shippedOnMarketplace.at ?? now, ...(current.channel === "ebay" ? { ebayTrackingSyncedAt: now } : {}) }
        : {}),
      ...(invalidatesFinalizedProfit ? { profitFinalizedAt: null, finalizedNetProfitUsdCents: null } : {}),
      updatedAt: now,
    })
    // Guarding on the status this call validated against (not just tenantId/id) is this
    // function's optimistic-concurrency check: if another call already moved the order off
    // fromStatus between our read above and this write, this matches zero rows instead of
    // blindly overwriting whatever that other call just committed.
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId), eq(orders.status, fromStatus)))
    .returning();
  if (!updated) throw new OrderStatusConflictError(orderId, fromStatus);
  if (toStatus === "CANCELLED" || toStatus === "SHIPPED") {
    // The order has changed whatever happens here; a leftover notice can still be closed by hand.
    await closeSettledDoubleSales(db, tenantId, updated.productId).catch((err) => console.error("settled double sales", (err as Error).message));
  }
  return updated;
}

/**
 * What one item of an order cost to buy, entered or corrected after the sale (null: not known).
 * A profit already confirmed with another cost is no longer right: it goes back to unconfirmed.
 */
export async function setOrderCost(db: Database, tenantId: string, orderId: string, costJpy: number | null): Promise<{ before: number | null; order: OrderRow }> {
  const current = await getOrderById(db, tenantId, orderId);
  if (!current) throw new NotFoundError("order", orderId);
  if (current.costJpy === costJpy) return { before: costJpy, order: current };
  const [order] = await db
    .update(orders)
    .set({ costJpy, profitFinalizedAt: null, finalizedNetProfitUsdCents: null, updatedAt: new Date() })
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
    .returning();
  if (!order) throw new NotFoundError("order", orderId);
  return { before: current.costJpy, order };
}

/** Set once createShippingFulfillment has actually succeeded against eBay -- called by the
 *  admin-api route only after that call returns without throwing, never speculatively. */
export async function markEbayTrackingSynced(db: Database, tenantId: string, orderId: string): Promise<void> {
  await db
    .update(orders)
    .set({ ebayTrackingSyncedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)));
}

/**
 * The seller adds or corrects the tracking number of an eBay order already marked shipped.
 * Only until eBay has it: afterwards eBay's record would no longer match. Undefined when the
 * order is not in that state.
 */
export async function setEbayOrderTracking(
  db: Database,
  tenantId: string,
  orderId: string,
  tracking: { trackingNumber: string; shippingCarrierCode: string },
): Promise<OrderRow | undefined> {
  const [row] = await db
    .update(orders)
    .set({ ...tracking, updatedAt: new Date() })
    .where(
      and(
        eq(orders.tenantId, tenantId),
        eq(orders.id, orderId),
        eq(orders.channel, "ebay"),
        inArray(orders.status, ["SHIPPED", "DELIVERED"]),
        isNull(orders.ebayTrackingSyncedAt),
      ),
    )
    .returning();
  return row;
}

/** The tracking number reached eBay after all: its earlier failures leave the to-do list. */
export async function resolveTrackingErrors(db: Database, tenantId: string, jobId: string): Promise<void> {
  await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.jobId, jobId), eq(syncErrors.errorCode, "ebay_tracking_sync_failed"), eq(syncErrors.resolved, false)));
}

/** Used by ebay-sync-worker's ebay_tracking_upload retry path to re-check
 *  ebayTrackingSyncedAt before calling eBay's Fulfillment API again -- a retried job must
 *  never re-register the same shipment just because SQS redelivered or an operator re-clicked
 *  retry after the previous attempt actually already succeeded. */
export async function getOrderById(db: Database, tenantId: string, orderId: string): Promise<OrderRow | undefined> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
    .limit(1);
  return row;
}

function buildProfitInputs(order: ProfitOrder, usdPerJpy: number): OrderProfitInputs {
  return {
    costJpy: order.costJpy,
    quantity: order.quantity,
    salePriceJpy: order.salePriceJpy,
    salePriceUsdCents: order.salePriceUsdCents,
    ebayFeeUsdCents: order.ebayFeeUsdCents,
    paymentFeeUsdCents: order.paymentFeeUsdCents,
    shippingCostJpy: order.shippingCostJpy,
    adSpendUsdCents: order.adSpendUsdCents,
    fxCostUsdCents: order.fxCostUsdCents,
    returnAmountUsdCents: order.returnAmountUsdCents,
    usdPerJpy,
  };
}

/**
 * Live (not-yet-finalized) profit, computed on demand -- never stored unless finalized.
 * A cancelled order keeps the price it had, for showing, and earns nothing; leave it out of
 * any total (countsAsSale). A refunded one with no amount entered gave everything back.
 */
export function getLiveOrderProfit(order: ProfitOrder, usdPerJpy: number): OrderProfitResult {
  if (isPriceMissing(order)) return { revenueUsdCents: 0, costUsdCents: 0, netProfitUsdCents: 0, profitMarginBasisPoints: null };
  const profit = computeOrderProfit(buildProfitInputs(order, usdPerJpy));
  if (!countsAsSale(order)) return { revenueUsdCents: profit.revenueUsdCents, costUsdCents: 0, netProfitUsdCents: 0, profitMarginBasisPoints: null };
  if (order.status === "REFUNDED" && order.returnAmountUsdCents === null) {
    return computeOrderProfit({ ...buildProfitInputs(order, usdPerJpy), returnAmountUsdCents: profit.revenueUsdCents });
  }
  return profit;
}

/**
 * 利益確定 lifecycle stage (item #4). Safe to call more than once -- e.g. an admin corrects a
 * fee and re-finalizes -- because it only ever overwrites this order's own snapshot with a
 * fresh computation from this order's own current fields; it never adds to a running total,
 * which is exactly what keeps a later return/reprocessing from double-counting profit.
 */
export async function finalizeOrderProfit(db: Database, tenantId: string, orderId: string, usdPerJpy: number): Promise<OrderRow> {
  const [current] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
    .limit(1);
  if (!current) throw new NotFoundError("order", orderId);
  if (isPriceMissing(current)) throw new OrderPriceUnknownError(orderId);

  const profit = getLiveOrderProfit(current, usdPerJpy);
  const [updated] = await db
    .update(orders)
    .set({ finalizedNetProfitUsdCents: profit.netProfitUsdCents, profitFinalizedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)))
    .returning();
  if (!updated) throw new Error(`failed to finalize profit for orders row ${orderId}`);
  return updated;
}

export interface TenantMarginHistory {
  /** This tenant's own average realized cost-markup ratio (net profit / acquisition cost,
   *  same units as computeDynamicPrice's targetMarginRatio/costMarkupRatio -- NOT net profit
   *  / revenue, nor net profit / total expenses, either of which computeDynamicPrice would
   *  silently underprice against if fed in here instead) across its most recent finalized
   *  eBay orders. Null when there isn't a single usable order yet. */
  avgMarkupRatio: number | null;
  sampleSize: number;
}

/**
 * Feeds computeLearnedTargetMargin's personalized baseline (packages/core/src/margin-
 * learning.ts) -- a tenant's own track record in place of the platform's one-size-fits-all
 * DEFAULT_TARGET_MARGIN_RATIO. Scoped to eBay orders only: salePriceUsdCents is already
 * USD-denominated there, so no FX rate needs to stand in for whatever rate actually applied
 * back when each order was placed (a BASE/JPY order's margin would need that approximation,
 * which is fine for a live price *preview* but not for a figure this treats as ground truth).
 *
 * Cost here means acquisition cost ONLY (order.costJpy * order.quantity, converted to USD),
 * matching computeDynamicPrice's own costUsd -- NOT `revenue - netProfit`, which nets out
 * shipping, eBay/payment fees, ad spend, FX cost and returns too (see computeOrderProfit's
 * own costUsdCents, which folds all of those in). An earlier version of this function used
 * that reconstruction as a shortcut to avoid a second column read; it was wrong precisely
 * because it silently conflated "acquisition cost" with "total expenses," feeding
 * computeLearnedTargetMargin a systematically smaller ratio than targetMarginRatio actually
 * means, and so letting the repricer undercut this tenant's real realized markup. `usdPerJpy`
 * is necessarily today's rate, not whatever applied when each historical order was actually
 * priced -- an approximation accepted here the same way resolveLearnedMarginRatio's caller
 * already accepts it for a live price preview, not treated as exact to the order.
 */
export async function getTenantMarginHistory(
  db: Database,
  tenantId: string,
  usdPerJpy: number,
  limit = 50,
): Promise<TenantMarginHistory> {
  const rows = await db
    .select({ netProfit: orders.finalizedNetProfitUsdCents, costJpy: orders.costJpy, quantity: orders.quantity })
    .from(orders)
    .where(
      and(
        eq(orders.tenantId, tenantId),
        eq(orders.channel, "ebay"),
        isNotNull(orders.profitFinalizedAt),
        isNotNull(orders.costJpy),
        ne(orders.status, "CANCELLED"),
      ),
    )
    .orderBy(desc(orders.profitFinalizedAt))
    .limit(limit);

  const ratios = rows
    .filter((r): r is { netProfit: number; costJpy: number; quantity: number } => r.netProfit != null && r.costJpy != null)
    .map((r) => ({ costUsdCents: jpyToUsdCents(r.costJpy * r.quantity, usdPerJpy), netProfit: r.netProfit }))
    .filter((r) => r.costUsdCents > 0)
    .map((r) => r.netProfit / r.costUsdCents);

  if (ratios.length === 0) return { avgMarkupRatio: null, sampleSize: 0 };
  const avgMarkupRatio = ratios.reduce((sum, r) => sum + r, 0) / ratios.length;
  return { avgMarkupRatio, sampleSize: ratios.length };
}

export async function listOrdersForProduct(db: Database, tenantId: string, productId: string): Promise<OrderRow[]> {
  return db
    .select()
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.productId, productId)))
    .orderBy(desc(orders.placedAt));
}

/** Units tied up in orders placed but not yet shipped -- see getInventoryBreakdown's
 *  "reserved" figure, which calls this same list for its sum. */
export const RESERVED_ORDER_STATUSES: OrderStatus[] = [...UNSHIPPED_ORDER_STATUSES];

/** Cancelled or returned orders stay on やること this long, unless the seller decides sooner. */
export const RESTOCK_DECISION_DAYS = 14;

/** Units of an order there was no stock for, as alertDoubleSale recorded them (older records: the whole order). */
const shortUnits = (o: "orders" | "s") =>
  sql.raw(`coalesce((SELECT max(least(${o}.quantity, coalesce((e.payload->>'short')::int, (e.payload->>'quantitySold')::int, ${o}.quantity)))
    FROM sync_errors e WHERE e.tenant_id = ${o}.tenant_id AND e.error_code = 'possible_double_sale' AND e.product_id = ${o}.product_id
      AND e.channel = ${o}.channel AND e.payload->>'externalOrderId' = ${o}.external_order_id), 0)`);

/** What a cancelled order never took: there was no stock for it. A returned one had been sent, so it is all there. */
const NEVER_TAKEN = sql`CASE WHEN orders.status = 'CANCELLED' THEN ${shortUnits("orders")} ELSE 0 END`;

/**
 * What came back but belongs to a later order that is short: one still to be sent, or sent after
 * this one's item came back. (Sent before that, it was sent with another piece.)
 */
const OWED_TO_OTHERS = sql`coalesce((SELECT sum(${shortUnits("s")}) FROM orders s
  WHERE s.tenant_id = orders.tenant_id AND s.product_id = orders.product_id AND s.id <> orders.id AND s.created_at >= orders.created_at
    AND (s.status IN (${sql.join(UNSHIPPED_ORDER_STATUSES.map((v) => sql`${v}`), sql`, `)})
      OR (s.status <> 'CANCELLED' AND s.shipped_at > coalesce(orders.cancelled_at, orders.returned_at, orders.refunded_at)))), 0)::int`;

/** How many units a cancelled or returned order can give back to the stock, and why not all of them. */
export async function unitsToPutBack(db: Database, tenantId: string, orderId: string): Promise<{ units: number; neverTaken: number; owed: number }> {
  const [row] = await db.execute<{ quantity: number; never: number; owed: number }>(
    sql`SELECT orders.quantity, ${NEVER_TAKEN} AS never, ${OWED_TO_OTHERS} AS owed FROM orders WHERE orders.tenant_id = ${tenantId} AND orders.id = ${orderId}`,
  );
  if (!row) return { units: 0, neverTaken: 0, owed: 0 };
  return { units: Math.max(0, row.quantity - row.never - row.owed), neverTaken: row.never, owed: row.owed };
}

/**
 * Cancelled or returned of late, with units to put back, and the seller has neither put the stock back nor said it stays out
 * (services/lambdas/admin-api/src/order-restock.ts writes both to the audit log).
 */
export function awaitsRestockDecision(now = new Date()): SQL {
  const since = new Date(now.getTime() - RESTOCK_DECISION_DAYS * 86_400_000).toISOString();
  return sql`(${orders.status} IN ('CANCELLED', 'RETURNED', 'REFUNDED')
    AND greatest(${orders.cancelledAt}, ${orders.returnedAt}, ${orders.refundedAt}) >= ${since}::timestamptz
    AND orders.quantity > ${NEVER_TAKEN} + ${OWED_TO_OTHERS}
    AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.tenant_id = ${orders.tenantId} AND a.action IN ('order_restocked', 'order_restock_declined')
      AND a.entity_type = 'order' AND a.entity_id = ${orders.id}::text))`;
}

/** The order list's ?status=: one status, UNSHIPPED for everything still to be sent, RESTOCK for the stock to decide on, or no condition. */
export function orderStatusCondition(status: string | undefined): SQL | undefined {
  if (status === "UNSHIPPED") return inArray(orders.status, [...UNSHIPPED_ORDER_STATUSES]);
  if (status === "RESTOCK") return awaitsRestockDecision();
  const one = OrderStatusSchema.safeParse(status);
  return one.success ? eq(orders.status, one.data) : undefined;
}

export async function listOrders(
  db: Database,
  tenantId: string,
  options: { status?: OrderStatus; limit?: number } = {},
): Promise<OrderRow[]> {
  const limit = options.limit ?? 100;
  if (options.status) {
    return db
      .select()
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.status, options.status)))
      .orderBy(desc(orders.placedAt))
      .limit(limit);
  }
  return db.select().from(orders).where(eq(orders.tenantId, tenantId)).orderBy(desc(orders.placedAt)).limit(limit);
}

export async function listReservedOrdersForProduct(db: Database, tenantId: string, productId: string): Promise<OrderRow[]> {
  return db
    .select()
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.productId, productId), inArray(orders.status, RESERVED_ORDER_STATUSES)));
}

/**
 * Of these channel order ids, the ones this platform already has in hand: recorded as an
 * order (the sale's Phase A ran), waiting as a pending/processing inventory_sync job, or done
 * with in the last hour without an order: a product this service does not have (decision 153).
 *
 * The sales poll looks back several minutes on every run, so without this every order was
 * fetched (BASE: one detail call each) and enqueued again on each run inside that window --
 * up to 5 jobs per real sale, each holding one inventory-sync slot. Two queries per call,
 * whatever the number of orders: the orders lookup uses the (channel, external_order_id,
 * product_id) unique index, the jobs lookup the (type, status, ...) index.
 */
export async function findHandledSaleOrderIds(
  db: Database,
  tenantId: string,
  channel: string,
  externalOrderIds: string[],
): Promise<Set<string>> {
  const handled = new Set<string>();
  if (externalOrderIds.length === 0) return handled;
  const recorded = await db
    .selectDistinct({ id: orders.externalOrderId })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.channel, channel), inArray(orders.externalOrderId, externalOrderIds)));
  for (const row of recorded) handled.add(row.id);

  const queued = await db.execute<{ id: string }>(sql`
    SELECT DISTINCT payload -> 'sale' ->> 'externalOrderId' AS id
    FROM jobs
    WHERE type = 'inventory_sync'
      AND (status IN ('pending', 'processing') OR (status = 'completed' AND available_at > now() - interval '1 hour'))
      AND payload ->> 'tenantId' = ${tenantId}
      AND payload -> 'sale' ->> 'channel' = ${channel}
      AND payload -> 'sale' ->> 'externalOrderId' IN ${sql`(${sql.join(externalOrderIds.map((id) => sql`${id}`), sql`, `)})`}
  `);
  for (const row of queued) if (row.id) handled.add(row.id);
  return handled;
}
