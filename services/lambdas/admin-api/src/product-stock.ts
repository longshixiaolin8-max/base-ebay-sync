/**
 * V2 一元管理: the seller sets a product's stock from this service. BASE holds the stock (it is
 * the source of truth), so the number goes to BASE first, then to this service's inventory,
 * then to eBay through the usual update (with the safety buffer applied there).
 *
 * Stock moves on its own (sales on either site), so an edit is a statement about the number
 * the seller saw. It is refused, never forced, when that number is no longer true:
 * - a sale changed the stock here or on BASE since the seller looked ("stock_changed");
 * - an eBay sale is still on its way to BASE ("stock_busy");
 * - the BASE item has variations, whose stock is set per variation ("has_variations").
 * An item deleted on BASE has no stock there: this service's number is the stock then, as for a
 * product on eBay alone (decision 213).
 * An eBay sale processed between the check and the write is kept: it comes off the new number
 * (applySellerStockEdit). A stock edit is recorded in the product's history but is not
 * retried or undone later: by then sales may have moved the number.
 */
import {
  applySellerStockEdit,
  type Database,
  type FieldDiff,
  inventoryMaster,
  recordProductChange,
  settleChangeTarget,
} from "@ai-ec/db";
import { and, eq } from "drizzle-orm";
import { baseRefusal } from "./base-refusal.js";
import {
  type BaseItemAccess,
  baseItemIdOf,
  baseListingIdOf,
  isEbayPublished,
  loadProduct,
  productHome,
  type ProductEditDeps,
  ProductEditError,
  type ProductEditResult,
  sendToEbay,
} from "./product-edit.js";

export const STOCK_MAX = 9_999;

export interface StockEdit {
  /** The stock the seller saw when entering the new number. */
  seen: number;
  stock: number;
}

export function validateStockEdit(raw: unknown): StockEdit {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const ok = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= STOCK_MAX;
  if (!ok(r.stock)) throw new ProductEditError("invalid_edit", `在庫数は0〜${STOCK_MAX.toLocaleString()}の整数で入力してください。`);
  if (!ok(r.seen)) throw new ProductEditError("invalid_edit", "画面を読み込み直してから入力してください。");
  return { seen: r.seen as number, stock: r.stock as number };
}

export type StockEditResult = ProductEditResult & { quantity?: number };

function changed(now: number): ProductEditError {
  return new ProductEditError(
    "stock_changed",
    `在庫数が ${now} 個に変わっています(売れた・BASE で変更された可能性があります)。今の数を確かめてから入れ直してください。`,
  );
}

/** The item on BASE now; null when BASE says it does not have it. BASE's refusal is said in words, not as a failure of this service. */
export async function readFromBase(access: BaseItemAccess) {
  return access.getItem().catch((err: unknown) => {
    throw new ProductEditError("base_unread", `BASE の今の内容を確かめられなかったため、何も変えていません。${baseRefusal(err)}`);
  });
}

function busy(): ProductEditError {
  return new ProductEditError("stock_busy", "eBay で売れた分を BASE に反映しているところです。数分後にもう一度試してください。");
}

export async function editStock(deps: ProductEditDeps, productId: string, edit: StockEdit): Promise<StockEditResult> {
  const { db, tenantId } = deps;
  const product = await loadProduct(db, tenantId, productId);
  const home = productHome(product);
  const itemId = baseItemIdOf(product.sku);
  if (!home || (home === "base" && !itemId)) {
    throw new ProductEditError("not_a_base_product", "この商品は BASE の商品ではないため、ここでは在庫を変えられません。");
  }
  const [inventory] = await (db as Database)
    .select()
    .from(inventoryMaster)
    .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
    .limit(1);
  if (!inventory) throw new ProductEditError("product_not_found", "この商品の在庫の記録がまだありません。取り込みが終わってからもう一度試してください。");
  if (home === "app") return editAppStock(deps, productId, product, inventory, edit);
  if (inventory.quantity !== edit.seen) throw changed(inventory.quantity);
  if (edit.stock === edit.seen) return { changeId: null, fields: {}, quantity: inventory.quantity };

  const access = await deps.baseItem(itemId!);
  if (!access) throw new ProductEditError("base_not_connected", "BASE が接続されていません。設定から BASE を接続してください。");
  const remote = await readFromBase(access);
  if (!remote) return writeStock(deps, productId, product, edit, null);
  if (inventory.ebaySoldSinceBaseSync > 0) throw busy();
  if (remote.hasVariations) {
    throw new ProductEditError("has_variations", "色・サイズなどのバリエーションがある商品の在庫は、BASE で種類ごとに変えてください。");
  }
  if (remote.quantity !== edit.seen) throw changed(remote.quantity);

  const fields = { stock: { before: edit.seen, after: edit.stock } } as unknown as FieldDiff;
  const changeId = await recordProductChange(db, {
    tenantId,
    productId,
    source: "admin",
    actor: deps.actor,
    fields,
    baseContentHash: product.contentHash,
    channels: ["base"],
  });
  try {
    await access.setStock(edit.stock);
  } catch (err) {
    const message = `BASE への反映に失敗しました: ${baseRefusal(err)}`;
    await settleChangeTarget(db, tenantId, changeId, "base", "failed", message);
    return { changeId, fields, base: { status: "failed", message } };
  }
  const { quantity } = await applySellerStockEdit(db, tenantId, productId, { seenQuantity: edit.seen, newQuantity: edit.stock, baseSeq: remote.updatedAt });
  await settleChangeTarget(db, tenantId, changeId, "base", "applied");
  const result: StockEditResult = { changeId, fields, base: { status: "applied" }, quantity };
  if (await isEbayPublished(db, tenantId, productId)) {
    await sendToEbay(deps, productId, changeId);
    result.ebay = { status: "queued" };
  }
  return result;
}

/**
 * A product listed from this service to eBay alone: no BASE item, so this service's number is
 * the stock. Same rule as for BASE (refused when a sale moved it since the seller looked; a
 * sale applied in between still comes off), then eBay gets the new number through its update.
 */
async function editAppStock(
  deps: ProductEditDeps,
  productId: string,
  product: { contentHash: string },
  inventory: { quantity: number; ebaySoldSinceBaseSync: number },
  edit: StockEdit,
): Promise<StockEditResult> {
  const { db, tenantId } = deps;
  if (inventory.quantity !== edit.seen) throw changed(inventory.quantity);
  if (edit.stock === edit.seen) return { changeId: null, fields: {}, quantity: inventory.quantity };

  // Also listed on BASE (sent there directly): BASE must show what this service expects, or a
  // BASE sale is still on its way here; then BASE is given the new number first, as for a BASE
  // product, so a failure there changes nothing.
  const baseItemId = await baseListingIdOf(db, tenantId, productId);
  let access: BaseItemAccess | null = null;
  if (baseItemId) {
    access = await deps.baseItem(baseItemId);
    if (!access) throw new ProductEditError("base_not_connected", "BASE が接続されていません。設定から BASE を接続してください。");
    const remote = await readFromBase(access);
    if (remote && inventory.ebaySoldSinceBaseSync > 0) throw busy();
    if (remote && remote.quantity !== edit.seen) throw changed(remote.quantity);
    if (!remote) access = null;
  }
  return writeStock(deps, productId, product, edit, access);
}

/** The number, on BASE first when the item is there, then here, then on eBay. */
export async function writeStock(deps: ProductEditDeps, productId: string, product: { contentHash: string }, edit: StockEdit, access: BaseItemAccess | null): Promise<StockEditResult> {
  const { db, tenantId } = deps;
  const fields = { stock: { before: edit.seen, after: edit.stock } } as unknown as FieldDiff;
  const changeId = await recordProductChange(db, {
    tenantId,
    productId,
    source: "admin",
    actor: deps.actor,
    fields,
    baseContentHash: product.contentHash,
    channels: access ? ["base"] : [],
  });
  const result: StockEditResult = { changeId, fields };
  if (access) {
    try {
      await access.setStock(edit.stock);
    } catch (err) {
      const message = `BASE への反映に失敗しました: ${baseRefusal(err)}`;
      await settleChangeTarget(db, tenantId, changeId, "base", "failed", message);
      return { changeId, fields, base: { status: "failed", message } };
    }
    await settleChangeTarget(db, tenantId, changeId, "base", "applied");
    result.base = { status: "applied" };
  }
  const { quantity } = await applySellerStockEdit(db, tenantId, productId, { seenQuantity: edit.seen, newQuantity: edit.stock, channel: "ebay" });
  result.quantity = quantity;
  if (await isEbayPublished(db, tenantId, productId)) {
    await sendToEbay(deps, productId, changeId);
    result.ebay = { status: "queued" };
  }
  return result;
}
