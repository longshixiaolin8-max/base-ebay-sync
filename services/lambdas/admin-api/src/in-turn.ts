import { createDbIdempotencyStore, type Database, idempotencyKeys } from "@ai-ec/db";
import { eq } from "drizzle-orm";

/** Another request is changing the same product right now. */
export class ProductBusyError extends Error {
  readonly code = "product_busy";
  constructor() {
    super("この商品は、いま別の操作で変更しています。少し待ってから、画面を読み込み直して確かめてください。");
    this.name = "ProductBusyError";
  }
}

/** Longer than a request may run: only one that died keeps a product this long. */
const HELD_SECONDS = 120;

/**
 * Changes to one product, one at a time: a button pressed twice, two people, two screens. Each of
 * them looks first (is it on BASE? is the stock still what the seller saw?) and then calls BASE, so
 * two at the same moment would both find nothing and put the item on BASE twice. The second is
 * refused, not queued: what it was based on is about to change.
 */
export async function inTurn<T>(db: Database, tenantId: string, productId: string, work: () => Promise<T>): Promise<T> {
  const store = createDbIdempotencyStore(db, tenantId);
  const key = `${tenantId}:product-change:${productId}`;
  if (await store.tryClaim(key, HELD_SECONDS)) throw new ProductBusyError();
  try {
    return await work();
  } finally {
    await db.delete(idempotencyKeys).where(eq(idempotencyKeys.key, key));
  }
}
