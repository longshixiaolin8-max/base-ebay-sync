import { productMaster, syncErrors, type Database } from "@ai-ec/db";
import { failsForAll, type ExternalProduct } from "@ai-ec/core";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { and, eq, inArray, sql } from "drizzle-orm";

/**
 * Products BASE lists but cannot show (decision 253). BASE's list holds only the first photos, so
 * a new or changed product with that many is read by itself; one that failed used to stop the
 * whole import, stock included, at every run. Now the others go on, its stock is taken from the
 * list, and the seller is told.
 */
export const BASE_PRODUCT_UNREAD_CODE = "base_product_unread";
/** Of those that failed before, at most this many are tried at each run, in turn. */
const AT_ONCE = 3;
/** This many others in a row: BASE itself may be down. */
const FAILED_IN_A_ROW = 3;
const RUN_MS = 15 * 60_000;

const itemId = () => sql<string>`${syncErrors.payload}->>'externalProductId'`;
const open = (tenantId: string) => and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.errorCode, BASE_PRODUCT_UNREAD_CODE), eq(syncErrors.resolved, false));

export async function openUnreadProducts(db: Database, tenantId: string): Promise<string[]> {
  const rows = await db.select({ id: itemId() }).from(syncErrors).where(open(tenantId)).orderBy(syncErrors.createdAt, itemId());
  return [...new Set(rows.map((r) => r.id))];
}

/** Takes the stock BASE's list shows, for a product whose details cannot be read. */
export type StockOnly = (db: Database, tenantId: string, productId: string, item: ExternalProduct) => Promise<void>;

/** One run over a shop's products: which to read, which failed, and what the seller is told of it. */
export class UnreadProducts {
  private readonly before: Set<string>;
  private readonly again: Set<string>;
  private readonly settled = new Set<string>();
  private failed: Array<{ item: ExternalProduct; tell: boolean; madeHere?: string }> = [];
  private inARow = 0;

  constructor(before: readonly string[], now: Date) {
    this.before = new Set(before);
    const start = before.length > AT_ONCE ? Math.floor(now.getTime() / RUN_MS) % before.length : 0;
    this.again = new Set([...before.slice(start), ...before.slice(0, start)].slice(0, AT_ONCE));
  }

  has(id: string): boolean {
    return this.before.has(id);
  }

  /** Failed before, and not its turn: only its stock is taken. */
  passOver(item: ExternalProduct): boolean {
    if (!this.before.has(item.externalId) || this.again.has(item.externalId)) return false;
    this.failed.push({ item, tell: false });
    return true;
  }

  /** This product needs nothing more: read, not cut off in the list, or not one to bring in. */
  done(id: string): void {
    if (this.before.has(id)) this.settled.add(id);
    else this.inARow = 0;
  }

  /** Returns true when no more is to be read: signed out, no calls left, or BASE seems down. `tell`: something of it is missing here. */
  fail(item: ExternalProduct, err: unknown, tell: boolean): boolean {
    if (failsForAll(err)) return true;
    const known = this.before.has(item.externalId);
    this.failed.push({ item, tell: tell && !known });
    return !known && ++this.inARow >= FAILED_IN_A_ROW;
  }

  /** Read, and not kept: the database would not hold what BASE says of it. Told once, like the others.
   *  `madeHere`: the product of this service's own it is the BASE listing of; its stock comes another way. */
  unsaved(item: ExternalProduct, madeHere?: string): void {
    this.settled.delete(item.externalId);
    this.failed.push({ item, tell: !this.before.has(item.externalId), madeHere });
  }

  /** The shop's whole list was read: one not in it is gone from BASE. */
  gone(listed: ReadonlySet<string>): void {
    for (const id of this.before) if (!listed.has(id)) this.settled.add(id);
  }

  /** Called after each page, and once more at the end. */
  async save(db: Database, tenantId: string, stockOnly: StockOnly): Promise<void> {
    const failed = this.failed;
    this.failed = [];
    if (failed.length > 0) {
      const skus = failed.map((f) => `base-${f.item.externalId}`);
      const rows = await db.select({ id: productMaster.id, sku: productMaster.sku }).from(productMaster).where(and(eq(productMaster.tenantId, tenantId), inArray(productMaster.sku, skus)));
      const productIds = new Map(rows.map((r) => [r.sku, r.id]));
      for (const { item, tell, madeHere } of failed) {
        const productId = madeHere ?? productIds.get(`base-${item.externalId}`) ?? null;
        if (productId && !madeHere) await stockOnly(db, tenantId, productId, item);
        if (!tell) continue;
        const title = (item.title ?? "") || "名前のない商品";
        await recordSyncError(db, {
          tenantId,
          // No channel: one product says nothing about BASE as a whole, which isChannelIsolated reads from these rows.
          channel: null,
          productId,
          errorCode: BASE_PRODUCT_UNREAD_CODE,
          errorMessage: madeHere
            ? `「${title}」の、BASE で直した内容を取り込めません。`
            : productId
            ? `「${title}」の、BASE で直した内容を読み込めません。在庫の数は取り込んでいます。`
            : `BASE の商品「${title}」が、まだこのサービスに入っていません。`,
          payload: { externalProductId: item.externalId },
        });
      }
    }
    if (this.settled.size > 0) {
      await db.update(syncErrors).set({ resolved: true }).where(and(open(tenantId), inArray(itemId(), [...this.settled])));
      this.settled.clear();
    }
  }
}
