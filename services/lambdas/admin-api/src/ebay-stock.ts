/**
 * eBay の在庫をこのサービスの数に合わせる (decision 145).
 * GET  /admin/products/{id}/ebay-stock: the number eBay shows now and the one it should show.
 * POST /admin/products/{id}/ebay-stock: lowers eBay's number to it, on the seller's press.
 *
 * Only ever lowers. When eBay shows fewer than expected, a buyer may have just taken one and
 * the order may not have reached this service yet: raising it would sell that unit again.
 */
import { auditLog, calculateChannelAvailableQuantity, channelListings, type Database, inventoryMaster, productMaster, syncErrors } from "@ai-ec/db";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { and, eq } from "drizzle-orm";

export interface EbayStockPort {
  /** Null when eBay has no such item. */
  read(sku: string): Promise<number | null>;
  write(sku: string, quantity: number): Promise<void>;
}

export type EbayStockErrorCode = "not_on_ebay" | "not_found_on_ebay" | "stock_moved" | "ebay_has_fewer" | "invalid_request";
export const EBAY_STOCK_STATUS: Record<EbayStockErrorCode, number> = {
  not_on_ebay: 409,
  not_found_on_ebay: 409,
  stock_moved: 409,
  ebay_has_fewer: 409,
  invalid_request: 400,
};

export class EbayStockError extends Error {
  constructor(
    readonly code: EbayStockErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface EbayStockState {
  live: number;
  expected: number;
}

type Reader = Pick<Database, "select">;

async function expectedOnEbay(db: Reader, tenantId: string, productId: string): Promise<{ sku: string; expected: number }> {
  const [row] = await db
    .select({
      sku: channelListings.externalId,
      status: channelListings.status,
      pausedReason: channelListings.pausedReason,
      quantity: inventoryMaster.quantity,
      buffer: inventoryMaster.safetyStockBuffer,
      sourceChannel: productMaster.sourceChannel,
    })
    .from(channelListings)
    .innerJoin(inventoryMaster, eq(inventoryMaster.productId, channelListings.productId))
    .innerJoin(productMaster, eq(productMaster.id, channelListings.productId))
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  if (!row?.sku || row.status !== "published") throw new EbayStockError("not_on_ebay", "この商品は、今 eBay に出ていません。");
  // Held back so as not to sell at a loss: eBay shows 0 on purpose.
  const expected = row.pausedReason ? 0 : calculateChannelAvailableQuantity(row.quantity, row.buffer, "ebay", row.sourceChannel);
  return { sku: row.sku, expected };
}

async function readLive(port: EbayStockPort, sku: string): Promise<number> {
  const live = await port.read(sku);
  if (live === null) throw new EbayStockError("not_found_on_ebay", "eBay にこの出品が見つかりません。eBay の画面で、出品が終わっていないか確かめてください。");
  return live;
}

async function closeReports(db: Pick<Database, "update">, tenantId: string, productId: string): Promise<void> {
  await db
    .update(syncErrors)
    .set({ resolved: true })
    .where(
      and(
        eq(syncErrors.tenantId, tenantId),
        eq(syncErrors.productId, productId),
        eq(syncErrors.channel, "ebay"),
        eq(syncErrors.errorCode, "inventory_drift"),
        eq(syncErrors.resolved, false),
      ),
    );
}

export async function ebayStockState(db: Database, tenantId: string, productId: string, port: EbayStockPort): Promise<EbayStockState> {
  const { sku, expected } = await expectedOnEbay(db, tenantId, productId);
  return { live: await readLive(port, sku), expected };
}

export type LinkedStock = { status: "same" | "lowered" | "ebay_has_fewer"; live: number; expected: number } | { status: "failed" };

/**
 * A listing just joined to a product (decision 217): nothing sends its stock until the next
 * change, so more on eBay than there are is lowered now. Fewer stays, and is put on the seller's
 * list: what was sold on eBay before the link never reached this service. The link itself holds
 * whatever happens here; the daily check looks at the numbers again.
 */
export async function matchStockAfterLink(db: Database, tenantId: string, actor: string, productId: string, port: EbayStockPort): Promise<LinkedStock> {
  let seen: EbayStockState | undefined;
  try {
    seen = await ebayStockState(db, tenantId, productId, port);
    if (seen.live === seen.expected) return { status: "same", ...seen };
    if (seen.live > seen.expected) {
      await matchEbayStock(db, tenantId, actor, productId, seen, port);
      return { status: "lowered", ...seen };
    }
  } catch (err) {
    console.error("stock after link failed", { tenantId, productId, error: err instanceof Error ? err.message.slice(0, 500) : String(err) });
    if (!seen) return { status: "failed" };
  }
  await recordSyncError(db, {
    tenantId,
    channel: "ebay",
    productId,
    errorCode: "inventory_drift",
    errorMessage: `ebay reports quantity=${seen.live} but expected ${seen.expected} (just linked)`,
    payload: { liveQuantity: seen.live, expectedQuantity: seen.expected, channel: "ebay" },
  });
  return seen.live < seen.expected ? { status: "ebay_has_fewer", ...seen } : { status: "failed" };
}

/** `body` is what the seller was shown: { live, expected }. Anything else now, and nothing is sent. */
export async function matchEbayStock(
  db: Database,
  tenantId: string,
  actor: string,
  productId: string,
  body: unknown,
  port: EbayStockPort,
): Promise<EbayStockState & { changed: boolean }> {
  const shown = body as Partial<EbayStockState> | null;
  if (!Number.isInteger(shown?.live) || !Number.isInteger(shown?.expected)) throw new EbayStockError("invalid_request", "もう一度確かめてから押してください。");
  // The stock row is locked until eBay has answered, so a sale handled meanwhile waits and its
  // own push comes after this one: never this older number on top of it.
  return db.transaction(async (tx) => {
    await tx
      .select({ id: inventoryMaster.productId })
      .from(inventoryMaster)
      .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
      .for("update");
    const { sku, expected } = await expectedOnEbay(tx, tenantId, productId);
    const live = await readLive(port, sku);
    if (live === expected) {
      await closeReports(tx, tenantId, productId);
      return { live, expected, changed: false };
    }
    if (live !== shown!.live || expected !== shown!.expected) {
      throw new EbayStockError("stock_moved", "見ている間に在庫の数が変わりました。もう一度確かめてください。何も変えていません。");
    }
    if (live < expected) {
      throw new EbayStockError("ebay_has_fewer", "eBay のほうが少ないときは、ここからは増やせません。eBay で売れた直後のことがあります。");
    }
    await port.write(sku, expected);
    await closeReports(tx, tenantId, productId);
    await tx.insert(auditLog).values({
      tenantId,
      actor,
      action: "ebay_stock_matched",
      entityType: "product",
      entityId: productId,
      before: { quantity: live },
      after: { quantity: expected },
    });
    return { live: expected, expected, changed: true };
  });
}
