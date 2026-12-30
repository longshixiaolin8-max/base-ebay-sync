/**
 * A product whose BASE item is gone (deleted there, or another shop was connected) keeps the stock
 * it had, so it could not be archived and went on taking one of the plan's product slots. The
 * seller puts it away in one press: the stock here becomes 0 and the product is archived, by the
 * same rule as any sold-out product. Nothing is deleted, and it can be brought back.
 *
 * Never while it can still be bought: BASE itself must say it does not have the item (the mark on
 * the 商品 page can be old), and an eBay listing is the seller's to end (decision 212).
 */
import { archiveProduct, channelListings, inventoryMaster, jobs } from "@ai-ec/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { baseItemIdOf, loadProduct, productHome, type ProductEditDeps, ProductEditError } from "./product-edit.js";
import { readFromBase, writeStock } from "./product-stock.js";

export async function putAwayGone(deps: ProductEditDeps, productId: string): Promise<{ alreadyArchived: boolean; stockBefore: number }> {
  const { db, tenantId } = deps;
  const product = await loadProduct(db, tenantId, productId);
  const itemId = baseItemIdOf(product.sku);
  if (productHome(product) !== "base" || !itemId) throw new ProductEditError("not_a_base_product", "BASE から取り込んだ商品だけが対象です。");
  const [inventory] = await db
    .select({ quantity: inventoryMaster.quantity })
    .from(inventoryMaster)
    .where(and(eq(inventoryMaster.tenantId, tenantId), eq(inventoryMaster.productId, productId)))
    .limit(1);
  const stock = inventory?.quantity ?? 0;

  if (stock > 0) {
    const [ebay] = await db
      .select({ status: channelListings.status, externalId: channelListings.externalId })
      .from(channelListings)
      .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
      .limit(1);
    if (ebay && ebay.status !== "delisted" && (ebay.externalId || ["published", "update_pending", "publishing"].includes(ebay.status))) {
      throw new ProductEditError("on_ebay", "eBay でまだ売られています。もう売らないときは、先に eBay のセラーハブで出品を終了してください。");
    }
    const [running] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(inArray(jobs.status, ["pending", "processing"]), sql`${jobs.payload}->>'productId' = ${productId}`))
      .limit(1);
    if (running) throw new ProductEditError("job_in_progress", "この商品の処理が、まだ終わっていません。数分後にもう一度試してください。");

    const access = await deps.baseItem(itemId);
    if (!access) throw new ProductEditError("base_not_connected", "BASE が接続されていないため、商品が BASE に無いことを確かめられません。「BASE・eBayの接続」で BASE をつないでください。");
    if (await readFromBase(access)) throw new ProductEditError("still_on_base", "この商品は、いま BASE にあります。片づけませんでした。");
    await writeStock(deps, productId, product, { seen: stock, stock: 0 }, null);
  }

  const archived = await archiveProduct(db, tenantId, productId);
  // A number put in from another screen in between: it is for sale again.
  if (!archived.ok) throw new ProductEditError("stock_changed", "在庫の数が、いま変わりました。画面を読み込み直して確かめてください。");
  return { alreadyArchived: archived.alreadyArchived, stockBefore: stock };
}
