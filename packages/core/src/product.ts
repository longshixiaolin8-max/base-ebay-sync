import { z } from "zod";
import { ChannelType } from "./channel.js";

/**
 * The AWS-side "Product Master" — the single source of truth. BASE and eBay (and any
 * future channel) are always synced through this record, never directly with each other.
 */
export const ProductStatus = z.enum(["draft", "ai_generated", "active", "sold_out", "archived"]);
export type ProductStatus = z.infer<typeof ProductStatus>;

export const ProductMaster = z.object({
  id: z.string().uuid(),
  /** Canonical internal SKU. Generated once, never reused, immutable. */
  sku: z.string().min(1),
  sourceChannel: ChannelType,
  title: z.string().min(1),
  descriptionJa: z.string().default(""),
  brand: z.string().nullable().default(null),
  material: z.string().nullable().default(null),
  sizeLabel: z.string().nullable().default(null),
  priceJpy: z.number().int().nonnegative(),
  images: z.array(z.string().url()).default([]),
  status: ProductStatus,
  /** Hash of the fields that matter for downstream sync, used to detect BASE-side edits. */
  contentHash: z.string(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type ProductMaster = z.infer<typeof ProductMaster>;

/** A channel-specific listing derived from a ProductMaster row. */
export const ChannelListing = z.object({
  id: z.string().uuid(),
  productId: z.string().uuid(),
  channel: ChannelType,
  /** ID of the product/listing on the external channel (e.g. eBay offerId, BASE item_id). */
  externalId: z.string().nullable(),
  status: z.enum(["pending", "published", "update_pending", "error", "delisted"]),
  lastSyncedAt: z.coerce.date().nullable(),
  lastError: z.string().nullable().default(null),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type ChannelListing = z.infer<typeof ChannelListing>;

/** Central inventory truth. Every channel's stock is derived from this row. */
export const InventoryMaster = z.object({
  productId: z.string().uuid(),
  quantity: z.number().int().nonnegative(),
  /** Optimistic-lock version; every mutation must increment this to prevent double-sell races. */
  version: z.number().int().nonnegative(),
  soldOut: z.boolean(),
  updatedAt: z.coerce.date(),
});
export type InventoryMaster = z.infer<typeof InventoryMaster>;

/** Raw shape returned by a channel's product listing/detail API, before mapping to ProductMaster. */
export interface ExternalProduct {
  externalId: string;
  title: string;
  descriptionHtml: string;
  priceJpy: number;
  quantity: number;
  images: string[];
  updatedAt: Date;
  /** The shop's own item code (BASE 商品コード), when it has one. */
  identifier?: string;
  /** BASE: the item has variations (色・サイズ): its stock is the sum of theirs, set per variation. */
  hasVariations?: boolean;
  /** BASE: 非公開, not shown in the shop. */
  hidden?: boolean;
}

export interface SaleEvent {
  channel: ChannelType;
  externalProductId: string;
  /** The listing's title, when the order gives one (eBay). Only to name an item we do not have. */
  title?: string;
  /** Idempotency source: same order should never be double-processed. */
  externalOrderId: string;
  /** eBay's own line-item id within externalOrderId -- needed to later call eBay's
   *  Fulfillment API (createShippingFulfillment) for this specific line item. Undefined for
   *  a BASE sale, which has no such concept. Read it with ebayLineItems: an order with the
   *  same product on several lines holds them all (mergeSaleLines). */
  externalLineItemId?: string;
  /** The buyer's own contact info, when the channel's order API exposes it. Only BASE does
   *  (mail_address/first_name/last_name on its order detail response) -- eBay's API doesn't
   *  expose buyer email at all, and doesn't need to: eBay notifies the buyer itself once
   *  tracking is uploaded via createShippingFulfillment. */
  buyerEmail?: string;
  buyerName?: string;
  quantitySold: number;
  occurredAt: Date;
  /** Total amount actually charged for this line item, in the channel's own native
   *  currency as this platform already tracks it elsewhere (whole JPY for "base", USD cents
   *  for "ebay") -- undefined when the channel adapter doesn't parse a price out of its
   *  orders API response for this sale. Only one of these two is ever set, per channel. */
  salePriceJpy?: number;
  salePriceUsdCents?: number;
  /** ISO 3166-1 alpha-2 shipping destination country, when the channel's orders API exposes
   *  one. Only eBay attempts this today (needed for assessDdpRequirement) -- eBay's own
   *  shipTo address has been reported empty on some live orders, so this is best-effort and
   *  may be undefined even for an eBay sale. */
  shipToCountryCode?: string;
}
