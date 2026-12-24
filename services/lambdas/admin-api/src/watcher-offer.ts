/**
 * ウォッチしている人への値下げオファー (V3 A2, decision 101).
 * GET  /admin/products/{id}/watcher-offer: is anyone interested, and how far can the price go
 *      down without a loss. Reads eBay only.
 * POST /admin/products/{id}/watcher-offer: sends the offer to those buyers. It reaches real
 *      people and cannot be taken back here, so it happens only on the seller's press, for the
 *      price they were shown, never below the no-loss floor, and not twice while one is open.
 */
import {
  computePriceBands,
  type FxQuote,
  maxWatcherDiscount,
  PRICE_HOLD_LABELS,
  profitAtPrice,
  WATCHER_OFFER_DAYS,
  WATCHER_OFFER_MESSAGE,
  WATCHER_OFFER_MESSAGE_JA,
  WATCHER_OFFER_MIN_PERCENT,
  watcherDiscountChoices,
  watcherOfferPriceCents,
} from "@ai-ec/core";
import { auditLog, channelListings, type Database, getProfitPolicy, loadGuardProduct, productMaster } from "@ai-ec/db";
import { and, desc, eq, gt } from "drizzle-orm";

export const WATCHER_OFFER_SENT_ACTION = "ebay_watcher_offer_sent";

export interface WatcherOfferPort {
  fx(): Promise<FxQuote | null>;
  snapshot(sku: string): Promise<{ listingId: string | null; offerStatus: string | null; price: { cents: number; currency: string } | null }>;
  /** Null = could not be told. */
  hasInterestedBuyers(listingId: string): Promise<boolean | null>;
  send(offer: { listingId: string; priceCents: number; currency: string; message: string }): Promise<{ offers: number }>;
}

export type WatcherOfferErrorCode = "product_not_found" | "invalid_request" | "not_ready" | "price_changed" | "ebay_refused" | "ebay_unavailable" | "result_unknown";
export const WATCHER_OFFER_STATUS: Record<WatcherOfferErrorCode, number> = {
  product_not_found: 404,
  invalid_request: 400,
  not_ready: 409,
  price_changed: 409,
  ebay_refused: 409,
  ebay_unavailable: 502,
  result_unknown: 502,
};

export class WatcherOfferError extends Error {
  constructor(
    readonly code: WatcherOfferErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface WatcherOfferState {
  /** Whether an offer can be sent now; when not, `reason` says why in plain words. */
  available: boolean;
  reason: string | null;
  listedUsdCents: number | null;
  floorUsdCents: number | null;
  choices: Array<{ percent: number; priceUsdCents: number; profitJpy: number }>;
  message: string;
  messageJa: string;
  days: number;
  lastSentAt: string | null;
}

/** eBay's own refusals (Negotiation API error ids), in plain words. */
const EBAY_REFUSALS: Record<number, string> = {
  150008: "値引きが小さすぎると eBay に断られました。もう少し値引きしてください。",
  150011: "この出品は eBay で終了しています。",
  150012: "この出品が、つないでいる eBay アカウントに見つかりません。",
  150014: "eBay の在庫が足りないため送れません。",
  150015: "eBay が決めている最低価格より安いため送れません。値引きを小さくしてください。",
  150017: "この出品は eBay のオファーに対応していません。",
  150018: "この出品には、買い手からの値下げの相談がすでに届いています。eBay の画面で確認してください。",
  150019: "この出品には、すでに送ったオファーが残っています。期限が切れてから送ってください。",
  150020: "今は、オファーを送れる買い手がいません。",
  150022: "この出品で送れるオファーの上限に達しました。",
  150023: "eBay で送れるオファーの上限に達しました。時間をおいて試してください。",
};

function ebayRefusal(err: unknown): string | null {
  const e = err as { status?: unknown; body?: unknown };
  if (typeof e?.status !== "number" || e.status < 400 || e.status >= 500 || typeof e.body !== "string") return null;
  try {
    const ids = ((JSON.parse(e.body) as { errors?: Array<{ errorId?: unknown }> }).errors ?? []).map((x) => Number(x.errorId));
    for (const id of ids) if (EBAY_REFUSALS[id]) return EBAY_REFUSALS[id];
  } catch {
    // Not eBay's error shape.
  }
  return "eBay に断られたため、オファーは送られていません。";
}

interface Prepared {
  state: WatcherOfferState;
  listingId: string | null;
  currency: string;
}

async function prepare(db: Database, tenantId: string, productId: string, port: WatcherOfferPort, now: Date): Promise<Prepared> {
  const [product] = await db
    .select({ priceJpy: productMaster.priceJpy, costJpy: productMaster.costJpy, shippingCostUsdCents: productMaster.shippingCostUsdCents })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) throw new WatcherOfferError("product_not_found", "この商品が見つかりません。");

  const state: WatcherOfferState = {
    available: false,
    reason: null,
    listedUsdCents: null,
    floorUsdCents: null,
    choices: [],
    message: WATCHER_OFFER_MESSAGE,
    messageJa: WATCHER_OFFER_MESSAGE_JA,
    days: WATCHER_OFFER_DAYS,
    lastSentAt: null,
  };
  const no = (reason: string): Prepared => ({ state: { ...state, reason }, listingId: null, currency: "USD" });

  const [listing] = await db
    .select({ sku: channelListings.externalId, status: channelListings.status, pausedReason: channelListings.pausedReason })
    .from(channelListings)
    .where(and(eq(channelListings.tenantId, tenantId), eq(channelListings.productId, productId), eq(channelListings.channel, "ebay")))
    .limit(1);
  if (!listing?.sku || listing.status !== "published") return no("eBay に出品中の商品だけ送れます。");
  if (listing.pausedReason) return no("赤字防止のため eBay での販売を止めている商品です。");

  const [sent] = await db
    .select({ at: auditLog.createdAt })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.tenantId, tenantId),
        eq(auditLog.action, WATCHER_OFFER_SENT_ACTION),
        eq(auditLog.entityType, "product"),
        eq(auditLog.entityId, productId),
        gt(auditLog.createdAt, new Date(now.getTime() - WATCHER_OFFER_DAYS * 86_400_000)),
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  if (sent) {
    state.lastSentAt = sent.at.toISOString();
    return no(`オファーを送ったばかりです。${WATCHER_OFFER_DAYS}日の期限が切れてから、もう一度送れます。`);
  }

  // The no-loss floor needs the seller's own fee and shipping settings: without them, no offer.
  const [policy, fx, guardProduct] = await Promise.all([getProfitPolicy(db, tenantId), port.fx(), loadGuardProduct(db, tenantId, product)]);
  const r = computePriceBands(policy, guardProduct, fx, now);
  if (!r.ok) return no(`赤字にならない価格を計算できないため送れません(${r.reasons.map((x) => PRICE_HOLD_LABELS[x]).join("、")})。`);
  state.floorUsdCents = r.bands.floorUsdCents;

  let snap: Awaited<ReturnType<WatcherOfferPort["snapshot"]>>;
  let interested: boolean | null;
  try {
    snap = await port.snapshot(listing.sku);
    if (!snap.listingId || snap.offerStatus !== "PUBLISHED" || !snap.price) return no("eBay でこの出品が公開されていないため送れません。");
    if (snap.price.currency !== "USD") return no("ドルで出品している商品だけ送れます。");
    state.listedUsdCents = snap.price.cents;
    const max = maxWatcherDiscount(snap.price.cents, r.bands.floorUsdCents);
    if (max === null) return no(`eBay のオファーは${WATCHER_OFFER_MIN_PERCENT}%以上の値引きが必要ですが、この商品はそこまで下げると赤字防止の下限を下回ります。`);
    interested = await port.hasInterestedBuyers(snap.listingId);
    state.choices = watcherDiscountChoices(max).map((percent) => {
      const priceUsdCents = watcherOfferPriceCents(snap.price!.cents, percent);
      return { percent, priceUsdCents, profitJpy: profitAtPrice(r.bands, priceUsdCents).profitJpy };
    });
  } catch {
    throw new WatcherOfferError("ebay_unavailable", "eBay から読めませんでした。時間をおいてもう一度お試しください。");
  }
  if (interested === false) return no("今は、オファーを送れる買い手がいません。");
  if (interested === null) return no("出品が多く、送れる買い手がいるか確かめられませんでした。eBay の画面から送ってください。");
  return { state: { ...state, available: true }, listingId: snap.listingId, currency: snap.price.currency };
}

export async function watcherOfferState(db: Database, tenantId: string, productId: string, port: WatcherOfferPort, now = new Date()): Promise<WatcherOfferState> {
  return (await prepare(db, tenantId, productId, port, now)).state;
}

/** `body.priceUsdCents` is the price the seller was shown: a different one now stops the send. */
export async function sendWatcherOffer(
  db: Database,
  tenantId: string,
  actor: string,
  productId: string,
  body: unknown,
  port: WatcherOfferPort,
  now = new Date(),
): Promise<{ offers: number; percent: number; priceUsdCents: number; sentAt: string }> {
  const { percent, priceUsdCents } = (body ?? {}) as { percent?: unknown; priceUsdCents?: unknown };
  if (!Number.isInteger(percent) || !Number.isInteger(priceUsdCents)) throw new WatcherOfferError("invalid_request", "値引きを選んでください。");

  const { state, listingId, currency } = await prepare(db, tenantId, productId, port, now);
  if (!state.available || !listingId) throw new WatcherOfferError("not_ready", state.reason ?? "今は送れません。");
  const choice = state.choices.find((c) => c.percent === percent);
  if (!choice || choice.priceUsdCents !== priceUsdCents) {
    throw new WatcherOfferError("price_changed", "価格か赤字防止の下限が変わりました。送っていません。もう一度確かめてから送ってください。");
  }

  let offers: number;
  try {
    ({ offers } = await port.send({ listingId, priceCents: choice.priceUsdCents, currency, message: WATCHER_OFFER_MESSAGE }));
  } catch (err) {
    const refused = ebayRefusal(err);
    if (refused) throw new WatcherOfferError("ebay_refused", refused);
    throw new WatcherOfferError("result_unknown", "eBay の返事を受け取れず、送れたか分かりません。もう一度押す前に、eBay の画面で確かめてください。");
  }
  await db.insert(auditLog).values({
    tenantId,
    actor,
    action: WATCHER_OFFER_SENT_ACTION,
    entityType: "product",
    entityId: productId,
    before: { priceUsdCents: state.listedUsdCents },
    after: { percent: choice.percent, priceUsdCents: choice.priceUsdCents, offers },
    createdAt: now,
  });
  return { offers, percent: choice.percent, priceUsdCents: choice.priceUsdCents, sentAt: now.toISOString() };
}
