import { appendBaseTemplate, BASE_DAILY_NEW_ITEMS, draftFreshness, jstDayWindowStart, NEW_LISTING_MAX_PHOTOS, pickTemplate } from "@ai-ec/core";
import {
  aiListingDraft,
  channelListings,
  countBaseItemsCreatedSince,
  inventoryMaster,
  listingHolds,
  listListingTemplates,
  productMaster,
  publishAppProductOnBase,
  recordAppProductBaseFailure,
  type Database,
} from "@ai-ec/db";
import { and, desc, eq, gte, like, sql } from "drizzle-orm";
import { BASE_ITEM_HOLD_MESSAGES, type BaseItemHold } from "@ai-ec/lambda-shared";
import { baseFailureMessage, type BaseShop, NewListingError } from "./new-listing.js";

/**
 * 途中から一括で連携: a product on one site only, put on the other later, many at once from the
 * products page. Each direction uses the flow that already exists for it:
 *  - BASE → eBay: a BASE product's eBay draft (rules first, AI only as fallback) is made if it
 *    has none; one that is ready is approved by the seller's same bulk step as before.
 *  - eBay → BASE: a product made here for eBay alone gets its BASE item the way 「BASE と
 *    eBay」 makes one: hidden, photos in order, then shown with the stock under the stock lock.
 *    Its identifier is the one the product was made with, so an item an earlier attempt created
 *    is found again instead of made twice; photos already on it are not sent again.
 * Nothing is guessed: a product without Japanese text or photos is not sent, with the reason.
 */

export class CrossListError extends Error {
  constructor(
    readonly code: "not_found" | "not_applicable" | "has_variations" | "base_not_connected" | "ebay_not_connected" | "base_quota" | "daily_limit" | "base_failed",
    message: string,
  ) {
    super(message);
    this.name = "CrossListError";
  }
}

export type AddToBaseResult = { status: "published" } | { status: "continuing"; imagesAdded: number; photoCount: number };

export interface AddToBaseDeps {
  db: Database;
  tenantId: string;
  /** Runs `fn` against the shop's BASE (counted in its quota); throws CrossListError when not connected / out of quota. */
  withBase<T>(fn: (shop: BaseShop) => Promise<T>): Promise<T>;
  /** True while this request may still make `n` more outside calls. */
  canCall(n: number): boolean;
  now?: () => Date;
}

/** New BASE items this shop made from this service today: listings and products put on BASE later. */
async function baseItemsMadeToday(db: Database, tenantId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(channelListings)
    .innerJoin(productMaster, eq(productMaster.id, channelListings.productId))
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.channel, "base"), like(productMaster.sku, "app-%"), gte(channelListings.createdAt, since)));
  // Counted from both records (a 「BASE と eBay」 listing is in each): over, never under, BASE's limit.
  return (row?.n ?? 0) + (await countBaseItemsCreatedSince(db, tenantId, since));
}

export async function addProductToBase(deps: AddToBaseDeps, productId: string): Promise<AddToBaseResult> {
  const { db, tenantId } = deps;
  const [product] = await db
    .select({
      sku: productMaster.sku,
      sourceChannel: productMaster.sourceChannel,
      title: productMaster.title,
      descriptionJa: productMaster.descriptionJa,
      priceJpy: productMaster.priceJpy,
      images: productMaster.images,
      quantity: inventoryMaster.quantity,
    })
    .from(productMaster)
    .leftJoin(inventoryMaster, eq(inventoryMaster.productId, productMaster.id))
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) throw new CrossListError("not_found", "商品が見つかりません。");
  if (product.sourceChannel === "base") throw new CrossListError("not_applicable", "この商品はもう BASE の商品です。");
  if (!product.sku.startsWith("app-")) {
    throw new CrossListError("not_applicable", "eBay から取り込んだ商品は日本語の商品名・説明がないため、まだ BASE に出せません。");
  }

  const [onBase] = await db
    .select({ status: channelListings.status })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "base")))
    .limit(1);
  if (onBase?.status === "published") return { status: "published" };

  const photos = product.images.filter((u) => u.startsWith("https://")).slice(0, NEW_LISTING_MAX_PHOTOS);
  if (photos.length === 0) throw new CrossListError("not_applicable", "写真がない商品は BASE に出せません。");
  if (!product.title.trim() || product.priceJpy <= 0) {
    throw new CrossListError("not_applicable", "商品名と価格を入れてから BASE に出してください。");
  }

  const identifier = product.sku.slice("app-".length);
  const now = deps.now?.() ?? new Date();
  const progress = (imagesAdded: number): AddToBaseResult => ({ status: "continuing", imagesAdded, photoCount: photos.length });
  try {
    if (!deps.canCall(2)) return progress(0);
    const found = await deps.withBase((shop) => shop.findItemIdByIdentifier(identifier));
    let itemId = found;
    let added = 0;
    if (itemId === null) {
      if ((await baseItemsMadeToday(db, tenantId, jstDayWindowStart(now))) >= BASE_DAILY_NEW_ITEMS) {
        throw new CrossListError("daily_limit", `BASE に新しく登録できるのは1日${BASE_DAILY_NEW_ITEMS}件までです。明日また出品してください。`);
      }
      const template = pickTemplate(await listListingTemplates(db, tenantId, "base"), null)?.body ?? null;
      // Hidden, so its stock is set again when it is shown (a sale on eBay may come first).
      itemId = await deps.withBase((shop) =>
        shop.addItem({
          title: product.title.trim(),
          detail: appendBaseTemplate(product.descriptionJa, template),
          price: product.priceJpy,
          stock: product.quantity ?? 0,
          identifier,
          visible: 0,
        }),
      );
    } else {
      // Made by an earlier attempt: carry on after the photos it already has.
      if (!deps.canCall(1)) return progress(0);
      added = (await deps.withBase((shop) => shop.getItem(found!)))?.images.length ?? 0;
    }

    const item = itemId;
    if (added < photos.length) {
      await deps.withBase(async (shop) => {
        while (added < photos.length && deps.canCall(1)) {
          await shop.addImage(item, added + 1, photos[added]!);
          added += 1;
        }
      });
      if (added < photos.length) return progress(added);
    }
    if (!deps.canCall(1)) return progress(added);
    await deps.withBase((shop) => publishAppProductOnBase(db, tenantId, productId, item, (quantity) => shop.showItem(item, quantity)));
    return { status: "published" };
  } catch (err) {
    // Not connected / out of quota / today's limit: nothing went wrong with the product itself.
    if ((err instanceof CrossListError && err.code !== "base_failed") || err instanceof NewListingError) throw err;
    const message = baseFailureMessage(err);
    await recordAppProductBaseFailure(db, tenantId, productId, message);
    throw new CrossListError("base_failed", message);
  }
}

export type AddToEbayResult = { status: "published" | "ready" | "held" | "drafting" };

export interface AddToEbayDeps {
  db: Database;
  tenantId: string;
  ebayConnected(): Promise<boolean>;
  /** What BASE says about the item before its draft is made; null when BASE could not be asked. */
  baseItem(sku: string): Promise<"ok" | "hidden" | "quota" | BaseItemHold | null>;
  /** Asks for the product's eBay draft (the usual ai-generate job, rules first). */
  requestDraft(productId: string): Promise<void>;
  /** The seller asked for the English itself: one older than the product's text is made again. */
  redraftStale?: boolean;
}

/**
 * BASE → eBay for one BASE product: already on eBay, a draft ready to approve, held for the
 * seller (確認待ち), or its draft requested now.
 */
export async function addProductToEbay(deps: AddToEbayDeps, productId: string): Promise<AddToEbayResult> {
  const { db, tenantId } = deps;
  const [product] = await db
    .select()
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) throw new CrossListError("not_found", "商品が見つかりません。");
  const [draft] = await db
    .select({ sourceContentHash: aiListingDraft.sourceContentHash, sourcePriceJpy: aiListingDraft.sourcePriceJpy })
    .from(aiListingDraft)
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, productId)))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(1);
  const redraft = deps.redraftStale === true && draft !== undefined && draftFreshness(draft, product) === "stale";
  if (product.sourceChannel !== "base" && !redraft) throw new CrossListError("not_applicable", "この商品はもう eBay 向けの商品です。");
  if (!(await deps.ebayConnected())) throw new CrossListError("ebay_not_connected", "eBay が接続されていません。設定から eBay を接続してください。");

  const [onEbay] = await db
    .select({ status: channelListings.status })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  if (onEbay?.status === "published") return { status: "published" };
  const [hold] = await db
    .select({ productId: listingHolds.productId })
    .from(listingHolds)
    .where(and(eq(listingHolds.tenantId, tenantId), eq(listingHolds.productId, productId)))
    .limit(1);
  if (hold) return { status: "held" };
  if (redraft) {
    await deps.requestDraft(productId);
    return { status: "drafting" };
  }
  if (draft) return { status: "ready" };
  // Told now rather than after the English is made. Only a hint: the publish itself asks again.
  if ((await deps.baseItem(product.sku)) === "variations") throw new CrossListError("has_variations", BASE_ITEM_HOLD_MESSAGES.variations);
  await deps.requestDraft(productId);
  return { status: "drafting" };
}
