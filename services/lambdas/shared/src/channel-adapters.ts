import { BaseAdapter } from "@ai-ec/adapter-base";
import type { ChannelAdapter, ChannelType } from "@ai-ec/core";
import { getAppCredentials, hasAppCredentials } from "./secrets.js";
import { createEbayAdapter, type EbayAppCredentials } from "./ebay.js";
import { createShopifyAdapter, type ShopifyAppCredentials } from "./shopify.js";

/** Was redeclared independently (with the same 2 fields) in oauth-base, product-fetch and
 *  tenant-offboarding's own handler.ts files -- one canonical export now that this module
 *  exists as the shared place for "today's implemented channels' credential shapes". */
export interface BaseAppCredentials {
  clientId: string;
  clientSecret: string;
}

/**
 * Builds every currently-implemented channel's ChannelAdapter from Secrets Manager, in one
 * place. Previously hand-rolled independently (identically) in inventory-sync-worker,
 * inventory-diff-check and tenant-offboarding's own handler.ts files -- each one fetching
 * both credentials and constructing `{ base: new BaseAdapter(...), ebay: createEbayAdapter(...) }`
 * itself. Centralizing it here means a worker that needs "all of today's real channel
 * adapters" no longer needs its own copy of that wiring.
 *
 * Returns a Partial keyed by ChannelType, not a full Record, because IMPLEMENTED_CHANNELS
 * (see @ai-ec/core) doesn't cover every ChannelType value -- amazon/rakuten/yahoo_shopping
 * simply have no entry, same as every caller's inline object had before this refactor. Adding
 * a real 4th channel means adding one line here, not editing 3 separate Lambda handlers.
 *
 * The shopify entry below has no shopDomain set -- it's the shared, shop-less singleton every
 * per-product method (getProduct/updateListing/delistProduct/setInventory/getInventory) parses
 * its own shop domain out of its externalId for; see ShopifyAdapter's own class doc comment in
 * @ai-ec/adapter-shopify for why a per-tenant shop domain can't live on this shared instance
 * the way BASE/eBay's app-level credentials do.
 */
export async function loadImplementedChannelAdapters(): Promise<Partial<Record<ChannelType, ChannelAdapter>>> {
  // Only channels whose app credentials are configured. Requiring all three used to fail
  // every caller outright when one channel nobody uses had no keys -- in production
  // (2026-12-09) inventory-sync failed every minute on the missing Shopify keys, so an eBay
  // sale would never have reached BASE's stock. A tenant with that channel connected but
  // no keys still fails loudly where the adapter is used (see inventory-sync-worker).
  const adapters: Partial<Record<ChannelType, ChannelAdapter>> = {};
  if (hasAppCredentials("base", process.env, "clientId")) {
    adapters.base = new BaseAdapter(await getAppCredentials<BaseAppCredentials>("base"));
  }
  if (hasAppCredentials("ebay", process.env, "clientId")) {
    adapters.ebay = createEbayAdapter(await getAppCredentials<EbayAppCredentials>("ebay"));
  }
  if (hasAppCredentials("shopify", process.env, "clientId")) {
    adapters.shopify = createShopifyAdapter(await getAppCredentials<ShopifyAppCredentials>("shopify"));
  }
  return adapters;
}
