import type { EbayShippingService } from "./buyer-shipping.js";
import type { ChannelType } from "./channel.js";
import type { ExternalProduct, SaleEvent } from "./product.js";

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken: string | null;
  /** Absolute expiry; adapters must refresh proactively before this. */
  expiresAt: Date;
  scope: string | null;
}

/** eBay refuses to publish an offer without these; they belong to the seller's own account. */
export interface EbayListingSetup {
  merchantLocationKey: string;
  fulfillmentPolicyId: string;
  paymentPolicyId: string;
  returnPolicyId: string;
}

export interface CreateListingInput {
  productId: string;
  titleEn: string;
  descriptionHtmlEn: string;
  priceUsd: number;
  quantity: number;
  images: string[];
  categoryId: string;
  itemSpecifics: Record<string, string | null>;
  sku: string;
  /** eBay ConditionEnum value (e.g. "NEW", "USED_VERY_GOOD") — never guessed by the adapter. */
  condition: string;
  /** eBay only: the seller's own ship-from location and policies for a new offer. */
  ebay?: EbayListingSetup;
  /** eBay only: not listed when eBay says listing it costs more than this (ListingFeeTooHighError). */
  maxListingFeeUsdCents?: number;
}

export interface UpdateListingInput extends Partial<Omit<CreateListingInput, "productId" | "sku" | "ebay" | "maxListingFeeUsdCents">> {
  /** eBay only: itemSpecifics are added to those the listing has, instead of taking their place. */
  mergeItemSpecifics?: boolean;
}

export interface ListProductsParams {
  since?: Date;
  cursor?: string;
}

export interface ListProductsResult {
  items: ExternalProduct[];
  nextCursor?: string;
}

/**
 * Every sales channel (BASE, eBay, and — in the future — Shopify/Amazon/Rakuten) is
 * integrated purely by implementing this interface. Sync workers, the AI pipeline and
 * the admin UI depend only on ChannelAdapter, never on a specific channel's SDK/API
 * shape. This is what keeps BASE and eBay from ever talking to each other directly:
 * both are just adapters plugged into the same Product/Inventory Master.
 *
 * Implementing this interface is necessary but not sufficient for a new channel to actually
 * work end-to-end -- see docs/adding-a-channel.md at the repo root for the rest of the
 * checklist (some of it automatic once you're on this interface, some of it genuinely
 * manual per channel).
 */
export interface ChannelAdapter {
  readonly channel: ChannelType;

  getAuthorizationUrl(state: string, redirectUri: string): string;
  exchangeCodeForToken(code: string, redirectUri: string): Promise<OAuthTokenSet>;
  refreshToken(refreshToken: string): Promise<OAuthTokenSet>;

  listProducts(accessToken: string, params: ListProductsParams): Promise<ListProductsResult>;
  getProduct(accessToken: string, externalId: string): Promise<ExternalProduct | null>;

  createListing(accessToken: string, input: CreateListingInput): Promise<{ externalId: string }>;
  updateListing(
    accessToken: string,
    externalId: string,
    input: UpdateListingInput,
  ): Promise<void>;
  delistProduct(accessToken: string, externalId: string): Promise<void>;

  setInventory(accessToken: string, externalId: string, quantity: number): Promise<void>;
  getInventory(accessToken: string, externalId: string): Promise<number | null>;
  /**
   * Whether the listing is still on sale there; only channels that can end one by themselves.
   * `priceUsdCents`: what a buyer pays there now; null when the answer does not give one clear price.
   */
  getListingState?(accessToken: string, externalId: string): Promise<{ state: ChannelListingState; priceUsdCents: number | null }>;

  /** The ways of sending in one of the seller's own shipping settings, and what each costs the buyer. */
  getShippingServices?(accessToken: string, policyId: string): Promise<EbayShippingService[]>;

  /** Sales that happened since `since`, used to detect "sold on this channel" events. */
  listRecentSales(accessToken: string, since: Date, options?: ListRecentSalesOptions): Promise<SaleEvent[]>;
}

/** "unknown": the channel's answer does not say, so nothing may be concluded from it. */
/** "on_hold": still a listing, but the channel hides it and lets nobody buy it until the seller fixes it. */
export type ChannelListingState = "live" | "on_hold" | "ended_by_seller" | "ended_by_ebay" | "unknown";

/**
 * Lets the caller spare per-order calls. A channel whose order list lacks line items (BASE)
 * fetches each order's detail; these hooks let it skip orders already handled and stop
 * when the caller's request budget is spent. Channels that get line items from the list
 * call may ignore them: the caller filters the returned sales the same way.
 */
export interface ListRecentSalesOptions {
  /** Of these order ids, the ones already handled (no detail call needed). */
  knownOrderIds?: (externalOrderIds: string[]) => Promise<Set<string>>;
  /** Asked before each per-order call; false stops fetching further orders this time. */
  canFetchMore?: () => boolean;
  /**
   * With this, an order whose details cannot be read is reported and the others are read all the
   * same. Without it, such an order throws.
   */
  unread?: {
    /** Orders that could not be read before: passed over in the list. */
    known: readonly string[];
    /** Of those, the ones to read now, after the list, whether or not they are in it. */
    again: readonly string[];
    onFailed: (externalOrderId: string) => void;
    /** One of `again` was read. */
    onRead: (externalOrderId: string) => void;
    /** Nothing more could be read (signed out, quota spent, one failure after another): what was read until then is returned. */
    onStopped: (error: Error) => void;
  };
}
