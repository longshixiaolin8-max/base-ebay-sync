import type {
  ChannelAdapter,
  ChannelListingState,
  CreateListingInput,
  EbayShippingService,
  ExternalProduct,
  ListProductsParams,
  ListProductsResult,
  OAuthTokenSet,
  SaleEvent,
  UpdateListingInput,
} from "@ai-ec/core";
import { ebayLineItems, fetchWithRetry, type ItemAspectSpec, type MarketListing, toEbayCarrierCode, toEbayTrackingNumber } from "@ai-ec/core";
import {
  EBAY_API_DEFAULT_HOST,
  EBAY_API_SANDBOX_HOST,
  EBAY_AUTH_DEFAULT_HOST,
  EBAY_IDENTITY_API_DEFAULT_HOST,
  EBAY_OAUTH_SCOPES,
  type EbayAdapterConfig,
} from "./config.js";
import type { EbayPublicKey } from "./notification.js";

/** Values kept per aspect (eBay lists the most used first). */
const MAX_ASPECT_VALUES = 300;

interface EbayTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

interface EbayInventoryItem {
  sku: string;
  product: { title: string; description: string; imageUrls: string[]; aspects?: Record<string, string[]> };
  availability: { shipToLocationAvailability: { quantity: number }; pickupAtLocationAvailability?: unknown };
}

interface EbayOffer {
  offerId: string;
  sku: string;
  status?: string;
  listing?: { listingId?: string; listingStatus?: string; listingOnHold?: boolean };
  format?: string;
  /** The offer's own limit on the quantity: a listing shows the smaller of it and the inventory item's. */
  availableQuantity?: number;
  pricingSummary?: { price?: { value: string; currency: string } };
  listingDescription?: string;
  [field: string]: unknown;
}

/**
 * What updateOffer accepts (EbayOfferDetailsWithId in eBay's own OpenAPI file) and this service
 * does not change itself. Left out: availableQuantity (see replaceOfferPreservingFields) and
 * listingStartDate ("doesn't apply to offers where the corresponding listing is already active").
 */
const OFFER_WRITABLE_FIELDS = [
  "categoryId",
  "charity",
  "extendedProducerResponsibility",
  "hideBuyerDetails",
  "includeCatalogProductDetails",
  "listingDuration",
  "listingPolicies",
  "lotSize",
  "merchantLocationKey",
  "quantityLimitPerBuyer",
  "regulatory",
  "secondaryCategoryId",
  "storeCategoryNames",
  "tax",
] as const;

/** Fields createOrReplaceInventoryItem clears when they are not sent back (InventoryItem in eBay's OpenAPI file). */
interface EbayItemWritableFields {
  condition?: string;
  conditionDescription?: string;
  conditionDescriptors?: unknown;
  packageWeightAndSize?: unknown;
}

/** What eBay itself currently shows for one SKU: the public page and the photos on it. */
export interface EbayListingSnapshot {
  /** eBay's public item number; null while the offer is unpublished (or there is no offer). */
  listingId: string | null;
  /** The buyer-facing page, on the sandbox site when the adapter talks to Sandbox. */
  pageUrl: string | null;
  /** eBay's offer status (PUBLISHED / UNPUBLISHED), or null when the SKU has no offer. */
  offerStatus: string | null;
  /** Photo URLs on the inventory item, in eBay's order; empty when the item is gone. */
  imageUrls: string[];
  /** The price eBay lists it at now, in cents; null without an offer or a readable price. */
  price: { cents: number; currency: string } | null;
}

/** One live listing on the seller's eBay, however it was made (eBay's own site included). */
export interface EbaySiteListing {
  itemId: string;
  title: string;
  /** The seller's own SKU, when the listing has one. */
  sku: string | null;
  price: { cents: number; currency: string } | null;
  /** eBay's stated number still for sale; null when eBay does not say. */
  quantityAvailable: number | null;
  imageUrl: string | null;
  pageUrl: string;
}

interface EbayOffersResponse {
  offers: EbayOffer[];
}

export interface EbayInventoryLocationAddress {
  addressLine1: string;
  addressLine2?: string;
  city: string;
  stateOrProvince: string;
  postalCode: string;
  country: string;
}

export interface EbayInventoryLocation {
  merchantLocationKey: string;
  merchantLocationStatus?: string;
  location?: { address?: Partial<EbayInventoryLocationAddress> };
}

/**
 * Whether a listing can be published from this place: switched on, and with what eBay needs
 * of a warehouse (country, and a postcode or a city and state; createInventoryLocation).
 * A place made on eBay's own site may lack them, and eBay then refuses the listing.
 */
export function isPublishableLocation(l: EbayInventoryLocation): boolean {
  return l.merchantLocationStatus === "ENABLED" && isPublishableAddress(l.location?.address);
}

export function isPublishableAddress(a: Partial<EbayInventoryLocationAddress> | undefined): boolean {
  return Boolean(a && /^[A-Z]{2}$/.test(a.country ?? "") && (a.postalCode?.trim() || (a.city?.trim() && a.stateOrProvince?.trim())));
}

/**
 * Verified against an independently-generated eBay Fulfillment API SDK (not eBay's own
 * developer.ebay.com docs, which this environment's network policy blocks fetching directly
 * -- github.com/sam-ecomdev/ebay-fulfillment-api's LineItem/Amount models, themselves
 * generated from eBay's real OpenAPI spec): `total` is the buyer-paid amount for this line
 * item after any line-item-level discount, as an Amount{value, currency} pair.
 */
interface EbayAmount {
  value: string;
  currency: string;
  /** The amount before eBay converted it to the seller's currency. */
  convertedFromValue?: string;
  convertedFromCurrency?: string;
}

/** An amount in US cents; null when eBay gives it in no dollars or not as a number. */
function usdCentsOf(amount: EbayAmount | undefined): number | null {
  const text = amount?.currency === "USD" ? amount.value : amount?.convertedFromCurrency === "USD" ? amount.convertedFromValue : undefined;
  const cents = text ? Math.round(Number(text) * 100) : NaN;
  return Number.isFinite(cents) ? cents : null;
}

/**
 * What eBay takes off this order, per line item: totalMarketplaceFee is "a cumulative total of fees
 * accrued that are deducted from seller payouts" (Fulfillment API release notes 1.19.2), given for the
 * order as a whole, so several items share it by price. Undefined when it is not known, also for 0
 * (an order not paid yet): never a free sale.
 */
function feeUsdCentsByItem(order: EbayOrder): Record<string, number> | undefined {
  const fee = usdCentsOf(order.totalMarketplaceFee);
  return fee === null || fee <= 0 ? undefined : shareByPrice(fee, order.lineItems ?? []);
}

/** An amount of the whole order, divided over its line items to the last cent. */
function shareByPrice(cents: number, items: EbayOrderLineItem[]): Record<string, number> | undefined {
  if (items.length === 0) return undefined;
  if (items.length === 1) return { [items[0]!.lineItemId]: cents };
  const totals = items.map((l) => usdCentsOf(l.total));
  const sum = totals.reduce<number>((s, t) => s + (t ?? 0), 0);
  if (totals.some((t) => t === null) || sum <= 0) return undefined;
  const out: Record<string, number> = {};
  let before = 0;
  let given = 0;
  items.forEach((l, i) => {
    before += totals[i]!;
    const upTo = Math.round((cents * before) / sum);
    out[l.lineItemId] = upTo - given;
    given = upTo;
  });
  return out;
}

interface EbayRefund {
  refundId?: string;
  /** "Not returned until the refund has been issued." */
  refundDate?: string;
  refundStatus?: string;
  amount?: EbayAmount;
}

/**
 * What the seller gave back, per line item (tax eBay collected is not in it). eBay lists a refund on
 * the order (paymentSummary.refunds), on the line items, or both; the same one counts once. One given
 * for the order as a whole is shared by price. Undefined when nothing was given back, or when it
 * cannot be told for sure: never a guess.
 */
function refundUsdCentsByItem(order: EbayOrder): Record<string, number> | undefined {
  const items = order.lineItems ?? [];
  const whole = order.paymentSummary?.refunds ?? [];
  const notDone = (r: EbayRefund) => !r.refundDate || r.refundStatus === "PENDING" || r.refundStatus === "FAILED";
  const failedIds = new Set(whole.filter((r) => r.refundId && notDone(r)).map((r) => r.refundId));
  const onItems = items.flatMap((l) => (l.refunds ?? []).filter((r) => !notDone(r) && !failedIds.has(r.refundId)).map((r) => ({ ...r, itemId: l.lineItemId })));
  const onOrder = whole.filter((r) => !notDone(r));
  // Without ids, one on the order and one on an item cannot be told apart from a single refund.
  if (onItems.length > 0 && onOrder.length > 0 && [...onItems, ...onOrder].some((r) => !r.refundId)) return undefined;
  const itemIds = new Set(onItems.map((r) => r.refundId));
  const rest = onOrder.filter((r) => !r.refundId || !itemIds.has(r.refundId));
  if (onItems.length + rest.length === 0) return undefined;
  if ([...onItems, ...rest].some((r) => usdCentsOf(r.amount) === null)) return undefined;
  const out: Record<string, number> = {};
  for (const r of onItems) out[r.itemId] = (out[r.itemId] ?? 0) + usdCentsOf(r.amount)!;
  const shared = rest.reduce((s, r) => s + usdCentsOf(r.amount)!, 0);
  if (shared > 0) {
    const parts = shareByPrice(shared, items);
    if (!parts) return undefined;
    for (const [id, cents] of Object.entries(parts)) out[id] = (out[id] ?? 0) + cents;
  }
  return out;
}
interface EbayOrderLineItem {
  lineItemId: string;
  /** Missing on a listing the seller made on eBay without one. */
  sku: string;
  title?: string;
  quantity: number;
  /** FULFILLED / IN_PROGRESS / NOT_STARTED (LineItemFulfillmentStatusEnum). */
  lineItemFulfillmentStatus?: string;
  total?: EbayAmount;
  refunds?: EbayRefund[];
}
/**
 * Shape per eBay's Fulfillment API type reference (FulfillmentStartInstruction / ContactAddress)
 * -- NOT verified against a live order response in this codebase, and a community-reported
 * eBay API issue has shipTo come back with an empty contactAddress on some live orders. Treated
 * as best-effort everywhere it's read (see shipToCountryCode on SaleEvent/assessDdpRequirement):
 * a missing countryCode must never be read as "destination confirmed non-US".
 */
interface EbayFulfillmentStartInstruction {
  shippingStep?: { shipTo?: { contactAddress?: { countryCode?: string } } };
}
interface EbayOrder {
  orderId: string;
  creationDate: string;
  lineItems: EbayOrderLineItem[];
  fulfillmentStartInstructions?: EbayFulfillmentStartInstruction[];
  /** Always returned by getOrders: cancelState NONE_REQUESTED when nobody asked to cancel;
   *  cancelledDate only once the order was cancelled (Fulfillment API, CancelStatus). */
  cancelStatus?: { cancelState?: string; cancelledDate?: string };
  totalMarketplaceFee?: EbayAmount;
  paymentSummary?: { refunds?: EbayRefund[] };
}

interface RawFulfillmentPolicy {
  fulfillmentPolicyId: string;
  name: string;
  handlingTime?: { value?: number; unit?: string };
  shippingOptions?: Array<{
    optionType?: string;
    shippingServices?: Array<{ shippingServiceCode?: string; freeShipping?: boolean; shippingCost?: { value?: string; currency?: string } }>;
  }>;
}
function shippingServicesOf(x: RawFulfillmentPolicy): EbayShippingService[] {
  return (x.shippingOptions ?? []).flatMap((o) =>
    (o.shippingServices ?? []).map((sv) => ({
      international: o.optionType === "INTERNATIONAL",
      service: sv.shippingServiceCode ?? "",
      free: sv.freeShipping === true,
      cost: sv.shippingCost?.value != null ? { value: sv.shippingCost.value, currency: sv.shippingCost.currency ?? "" } : null,
    })),
  );
}
interface RawReturnPolicy {
  returnPolicyId: string;
  name: string;
  returnsAccepted?: boolean;
  returnPeriod?: { value?: number; unit?: string };
  returnShippingCostPayer?: string;
}

/** A seller's own eBay business policies, shortened (see listBusinessPolicies). */
export interface EbayBusinessPolicies {
  fulfillment: Array<{
    id: string;
    name: string;
    /** Days to ship after payment, when eBay gives it in days. */
    handlingDays: number | null;
    services: EbayShippingService[];
  }>;
  payment: Array<{ id: string; name: string; immediatePay: boolean }>;
  return: Array<{ id: string; name: string; accepted: boolean; periodDays: number | null; buyerPaysReturn: boolean }>;
}

interface EbayAddress {
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  county?: string;
  stateOrProvince?: string;
  postalCode?: string;
  countryCode?: string;
}

/** Where to send one order's parcel, and what to know before sending it (see getOrderShipTo). */
export interface EbayOrderShipTo {
  /** null when eBay gives no address (it stops giving names and streets after 90 days). */
  address: {
    name: string | null;
    company: string | null;
    line1: string | null;
    line2: string | null;
    city: string | null;
    stateOrProvince: string | null;
    postalCode: string | null;
    countryCode: string | null;
    phone: string | null;
  } | null;
  /** The parcel goes to eBay's partner (its shipping programs, authentication), who sends it
   *  on: `address` is the partner's, never the buyer's home. */
  viaEbayPartner: boolean;
  /** Must be written on the label right above the street address, when eBay gives one. */
  referenceId: string | null;
  cancelled: boolean;
  cancelRequested: boolean;
  unpaid: boolean;
}

/** One order still to be sent, with the day eBay wants it sent by (see getOrdersToShip). */
export interface EbayOrderToShip extends EbayOrderShipTo {
  /** The earliest ship-by date of the line items not yet sent; null when eBay gives none. */
  shipBy: string | null;
}

/** The parts of a Fulfillment order that say where it goes. */
interface RawOrderShipTo {
  orderPaymentStatus?: string;
  cancelStatus?: { cancelState?: string; cancelledDate?: string };
  fulfillmentStartInstructions?: Array<{
    ebaySupportedFulfillment?: boolean;
    shippingStep?: {
      shipToReferenceId?: string;
      shipTo?: { fullName?: string; companyName?: string; primaryPhone?: { phoneNumber?: string }; contactAddress?: EbayAddress };
    };
  }>;
}

function shipToOf(order: RawOrderShipTo): EbayOrderShipTo {
  const instruction = order.fulfillmentStartInstructions?.find((i) => i.shippingStep?.shipTo);
  const shipTo = instruction?.shippingStep?.shipTo;
  const a = shipTo?.contactAddress ?? {};
  const text = (v: string | undefined) => v?.trim() || null;
  const cancelled = Boolean(order.cancelStatus?.cancelledDate);
  const cancelState = order.cancelStatus?.cancelState;
  return {
    // Without a street there is nothing to send to, even when a city or country is left.
    address: text(a.addressLine1)
      ? {
          name: text(shipTo?.fullName),
          company: text(shipTo?.companyName),
          line1: text(a.addressLine1),
          line2: text(a.addressLine2),
          city: text(a.city),
          stateOrProvince: text(a.stateOrProvince),
          postalCode: text(a.postalCode),
          countryCode: text(a.countryCode),
          phone: text(shipTo?.primaryPhone?.phoneNumber),
        }
      : null,
    viaEbayPartner: instruction?.ebaySupportedFulfillment === true,
    referenceId: text(instruction?.shippingStep?.shipToReferenceId),
    cancelled,
    cancelRequested: !cancelled && Boolean(cancelState) && cancelState !== "NONE_REQUESTED",
    unpaid: order.orderPaymentStatus === "PENDING" || order.orderPaymentStatus === "FAILED",
  };
}

/** What eBay says became of one order: cancelled or sent (see getOrderCancelStates). */
export interface EbayOrderCancelState {
  cancelled: boolean;
  requested: boolean;
  /**
   * Line items sent. Only those of one unit: eBay calls a line item FULFILLED as soon as any one
   * of its units is in a shipment, so with more than one the rest may still have to go.
   */
  shippedItemIds: string[];
  /** What eBay takes off for each line item; left out while it is not known. */
  feeUsdCentsByItem?: Record<string, number>;
  /** What the seller gave back on each line item so far; left out when nothing, or not clear. */
  refundUsdCentsByItem?: Record<string, number>;
}
interface EbayOrdersResponse {
  orders: EbayOrder[];
  /** Pagination metadata returned by Fulfillment getOrders. */
  total?: number;
  limit?: number;
  offset?: number;
  next?: string;
}

/**
 * eBay's error payload bundles a human-readable message with, for some errors (confirmed
 * live on errorId 25002/SELLING_PRIVILEGE_REQUIRED), a `parameters` array that embeds the
 * exact URL the seller needs to visit to resolve it -- e.g. "You need to create a seller's
 * account" plus "https://ebaypayonboardingweb.ebay.com/seller-reg?client=THIRD_PARTY_API".
 * Without this, that actionable detail was buried in a raw JSON blob only visible by
 * querying the database directly; no seller using this platform could self-serve it.
 *
 * errorId 25019 says the same thing whatever is wrong ("may contain improper words, or the
 * listing or seller may be in violation of eBay policy"). What it really is comes as a sentence
 * in the parameters (seen live 2026-12-28: a payout account not verified yet), so that is the
 * message.
 */
function parseEbayErrorDetail(body: string): { userMessage: string; actionUrl?: string } | null {
  let parsed: { errors?: Array<{ errorId?: number; message?: string; longMessage?: string; parameters?: Array<{ value?: string }> }> };
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const first = parsed.errors?.[0];
  const userMessage = (first?.errorId === 25019 ? sentenceIn(first.parameters) : null) ?? first?.longMessage ?? first?.message;
  if (!userMessage) return null;
  const actionUrl = first?.parameters?.map((p) => p.value).find((v) => typeof v === "string" && /^https?:\/\//.test(v));
  return { userMessage, actionUrl };
}

/** The first parameter that is a sentence for people: not markup, a link, a code or a number. */
function sentenceIn(parameters: Array<{ value?: string }> | undefined): string | null {
  for (const { value } of parameters ?? []) {
    if (typeof value !== "string" || /[<>]|^https?:/.test(value)) continue;
    const text = value.replace(/\{URL\d+\}[\s|]*/g, "").replace(/\s+/g, " ").trim();
    if (text.split(" ").length >= 5) return text;
  }
  return null;
}

/**
 * eBay's "Duplicate Policy" rejection (errorId 20400) names the policy that already has the
 * same settings in a `duplicatePolicyId` parameter (or, for one with the same name, in
 * `DuplicateProfileId`). Returns that id, or null for any other
 * error. Creating the three business policies is not atomic -- if one create failed, the
 * others already exist on eBay without their ids having been saved, and every retry would
 * otherwise fail on them (seen live on 2026-12-15 in the eBay Sandbox).
 */
export function duplicatePolicyIdOf(err: unknown): string | null {
  if (!(err instanceof EbayApiError) || err.status !== 400) return null;
  let parsed: { errors?: Array<{ errorId?: number; parameters?: Array<{ name?: string; value?: string }> }> };
  try {
    parsed = JSON.parse(err.body);
  } catch {
    return null;
  }
  for (const e of parsed.errors ?? []) {
    if (e.errorId !== 20400) continue;
    // Two shapes seen live (2026-12-15, Sandbox): same settings -> "duplicatePolicyId";
    // same name -> "DuplicateProfileId" (alongside "DuplicateProfileName"/"...Type").
    const id = e.parameters?.find((p) => /^duplicate(policy|profile)id$/i.test(p.name ?? ""))?.value;
    if (id) return id;
  }
  return null;
}

/** eBay would charge more for listing this than allowed: it was not listed. */
export class ListingFeeTooHighError extends Error {
  constructor(readonly usdCents: number) {
    super(`eBay's listing fee would be $${(usdCents / 100).toFixed(2)}`);
    this.name = "ListingFeeTooHighError";
  }
}

export class EbayApiError extends Error {
  /** eBay's own human-readable message for this error, when its body parses as eBay's error JSON shape. */
  readonly userMessage?: string;
  /** A URL eBay's error parameters point the seller to, when the error includes one (e.g. seller-registration flows). */
  readonly actionUrl?: string;

  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`eBay API error ${status}: ${body}`);
    this.name = "EbayApiError";
    const detail = parseEbayErrorDetail(body);
    this.userMessage = detail?.userMessage;
    this.actionUrl = detail?.actionUrl;
  }

  /** eBay looked at the request and said no: sending the same again changes nothing. Not a login problem, a rate limit or a fault on eBay's side. */
  get isRefusal(): boolean {
    return this.status >= 400 && this.status < 500 && ![401, 403, 429].includes(this.status);
  }
}

/**
 * Item #3 of the second hardening round ("自動ロールバック -- 誤同期した場合、直前の
 * 正常状態へ自動復元"). updateListing() makes two independent eBay API calls (the
 * inventory_item content PUT, then a separate offer price PUT) -- if the first succeeds
 * and the second fails, the live listing is left showing a new title/condition/quantity
 * next to a stale price, a real inconsistency a buyer could see. When that happens,
 * updateListing() reverts the content PUT back to what it was a moment before (the exact
 * state it already fetched to build the update) and throws this instead of the raw error,
 * so the caller knows a rollback happened and can record it -- the update still counts as
 * failed and flows through the normal sync_errors/retry path either way.
 */
export class EbayPartialUpdateRolledBackError extends Error {
  constructor(readonly cause: Error) {
    super(`eBay listing update partially applied then rolled back to its prior state: ${cause.message}`);
    this.name = "EbayPartialUpdateRolledBackError";
  }
}

/**
 * ChannelAdapter implementation for eBay, built on the Sell Inventory API
 * (inventory_item + offer + publish) and the Sell Fulfillment API (orders).
 *
 * We use our own SKU (ProductMaster.sku) as both the eBay inventory item SKU and as
 * ChannelListing.externalId — eBay's inventory items are addressed by merchant SKU, so
 * this avoids an extra lookup for every quantity/description update. Price changes go
 * through the associated offerId, which is looked up by SKU when needed.
 *
 * Endpoint paths follow eBay's public REST API docs; re-verify field names against the
 * current reference (developer.ebay.com/api-docs/sell/inventory) before production use.
 */
export class EbayAdapter implements ChannelAdapter {
  readonly channel = "ebay" as const;
  private readonly apiBaseUrl: string;
  private readonly authBaseUrl: string;
  private readonly identityApiBaseUrl: string;

  constructor(private readonly config: EbayAdapterConfig) {
    this.apiBaseUrl = config.apiBaseUrl ?? EBAY_API_DEFAULT_HOST;
    this.authBaseUrl = config.authBaseUrl ?? EBAY_AUTH_DEFAULT_HOST;
    this.identityApiBaseUrl = config.identityApiBaseUrl ?? EBAY_IDENTITY_API_DEFAULT_HOST;
  }

  getAuthorizationUrl(state: string, _redirectUri: string): string {
    const url = new URL(`${this.authBaseUrl}/oauth2/authorize`);
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", this.config.ruName);
    url.searchParams.set("scope", EBAY_OAUTH_SCOPES.join(" "));
    url.searchParams.set("state", state);
    return url.toString();
  }

  async exchangeCodeForToken(code: string): Promise<OAuthTokenSet> {
    return this.requestToken({ grant_type: "authorization_code", code, redirect_uri: this.config.ruName });
  }

  /**
   * The tenant-isolation fix that replaced oauth-{base,ebay}'s "default" externalAccountId
   * fallback: eBay's Commerce Identity API (GET {identityApiBaseUrl}/commerce/identity/v1/user/,
   * requires the commerce.identity.readonly scope on the USER's own access token, not an app
   * token) returns this account's immutable userId -- unlike username, it never changes even
   * if the seller renames their eBay account, which is exactly what oauth_connections needs
   * as a stable primary key, and it's also what eBay's own MARKETPLACE_ACCOUNT_DELETION
   * notification payload identifies the account by (see ebay-webhook's handleAccountDeletion).
   * Note the distinct apiz.* host -- this is the one eBay REST call this adapter makes that
   * is NOT served from this.apiBaseUrl.
   */
  async getAuthenticatedUserId(accessToken: string): Promise<string> {
    const res = await fetchWithRetry(`${this.identityApiBaseUrl}/commerce/identity/v1/user/`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const body = (await res.json()) as { userId?: string };
    if (!body.userId) {
      throw new EbayApiError(res.status, "eBay Identity API response had no userId field");
    }
    return body.userId;
  }

  async refreshToken(refreshToken: string): Promise<OAuthTokenSet> {
    const refreshed = await this.requestToken({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      scope: EBAY_OAUTH_SCOPES.join(" "),
    });
    // eBay's refresh_token grant response never includes a new refresh_token -- unlike
    // the authorization_code grant, it only ever returns a fresh access_token/expires_in.
    // eBay's refresh tokens are long-lived (~18 months) and intentionally not rotated on
    // every access-token renewal. requestToken() maps a response with no refresh_token
    // field to `null` (correct for the initial authorization_code exchange, where a
    // missing refresh_token really would mean none was issued) -- but here it would
    // silently overwrite the real, still-valid refresh token with null on every renewal,
    // permanently breaking auto-refresh after exactly one cycle and forcing a full manual
    // re-authorization every time the access token next expired.
    return { ...refreshed, refreshToken: refreshed.refreshToken ?? refreshToken };
  }

  /**
   * App-level token (client_credentials grant) for eBay APIs that don't act on behalf of a
   * connected seller, such as Taxonomy category lookups. No user OAuth connection required.
   */
  async getApplicationAccessToken(): Promise<string> {
    const { accessToken } = await this.requestToken({
      grant_type: "client_credentials",
      scope: "https://api.ebay.com/oauth/api_scope",
    });
    return accessToken;
  }

  /**
   * Active fixed-price listings like this one (Browse API item_summary/search, application
   * token). Active only: Browse does not return sold listings. Read only.
   */
  async searchActiveListings(
    appAccessToken: string,
    params: { q: string; categoryId?: string; limit: number },
  ): Promise<{ total: number; listings: MarketListing[] }> {
    const query = new URLSearchParams({ q: params.q, limit: String(params.limit), filter: "buyingOptions:{FIXED_PRICE}" });
    if (params.categoryId) query.set("category_ids", params.categoryId);
    const res = await fetchWithRetry(`${this.apiBaseUrl}/buy/browse/v1/item_summary/search?${query.toString()}`, {
      headers: {
        Authorization: `Bearer ${appAccessToken}`,
        "X-EBAY-C-MARKETPLACE-ID": this.config.marketplaceId ?? "EBAY_US",
      },
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const json = (await res.json()) as {
      total?: number;
      itemSummaries?: Array<{
        itemId: string;
        legacyItemId?: string;
        title?: string;
        price?: { value?: string; currency?: string };
        shippingOptions?: Array<{ shippingCost?: { value?: string; currency?: string } }>;
        condition?: string;
        itemWebUrl?: string;
        image?: { imageUrl?: string };
        itemLocation?: { country?: string };
      }>;
    };
    const cents = (v?: string) => (v !== undefined && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) : null);
    const listings: MarketListing[] = [];
    for (const it of json.itemSummaries ?? []) {
      const price = cents(it.price?.value);
      if (price === null || !it.price?.currency) continue;
      const shipping = (it.shippingOptions ?? [])
        .filter((o) => o.shippingCost?.currency === it.price!.currency)
        .map((o) => cents(o.shippingCost?.value))
        .filter((c): c is number => c !== null);
      listings.push({
        // The listing number shown on ebay.com/itm/..., the same id this service stores.
        itemId: it.legacyItemId ?? it.itemId,
        title: it.title ?? "",
        priceCents: price,
        currency: it.price.currency,
        shippingCents: shipping.length ? Math.min(...shipping) : null,
        condition: it.condition ?? null,
        url: it.itemWebUrl ?? null,
        imageUrl: it.image?.imageUrl ?? null,
        country: it.itemLocation?.country ?? null,
      });
    }
    return { total: json.total ?? listings.length, listings };
  }

  /** Lists real eBay Notification API topics (id, description, filterable) — used to find the
   * correct topicId to subscribe to instead of guessing one. */
  async listNotificationTopics(appAccessToken: string): Promise<unknown> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}/commerce/notification/v1/topic?limit=100`, {
      headers: { Authorization: `Bearer ${appAccessToken}` },
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    return res.json();
  }

  /**
   * One-time account-level setup required before any destination/subscription call will
   * succeed (eBay rejects those with errorId 195003 "Please provide configurations required
   * for notifications" until this is set).
   */
  async updateNotificationConfig(appAccessToken: string, alertEmail: string): Promise<void> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}/commerce/notification/v1/config`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${appAccessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ alertEmail }),
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
  }

  /**
   * One-time webhook onboarding step: registers our endpoint with eBay. eBay immediately
   * sends a GET ?challenge_code=... to the endpoint to verify ownership before this call
   * returns, so the endpoint must already be deployed and able to answer it.
   */
  async createNotificationDestination(
    appAccessToken: string,
    name: string,
    endpoint: string,
    verificationToken: string,
  ): Promise<{ destinationId: string }> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}/commerce/notification/v1/destination`, {
      method: "POST",
      headers: { Authorization: `Bearer ${appAccessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        status: "ENABLED",
        deliveryConfig: {
          endpoint,
          verificationToken,
          deliveryProtocol: "HTTPS",
          payloadVersion: "1.0",
        },
      }),
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const location = res.headers.get("Location");
    const destinationId = location?.split("/").pop();
    if (!destinationId) throw new Error("eBay createNotificationDestination did not return a destination id");
    return { destinationId };
  }

  async createNotificationSubscription(
    appAccessToken: string,
    topicId: string,
    destinationId: string,
  ): Promise<{ subscriptionId: string }> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}/commerce/notification/v1/subscription`, {
      method: "POST",
      headers: { Authorization: `Bearer ${appAccessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ topicId, destinationId, status: "ENABLED", payload: { format: "JSON", schemaVersion: "1.0" } }),
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const location = res.headers.get("Location");
    const subscriptionId = location?.split("/").pop();
    if (!subscriptionId) throw new Error("eBay createNotificationSubscription did not return a subscription id");
    return { subscriptionId };
  }

  /** Fetches the public key used to verify an inbound notification's X-EBAY-SIGNATURE header. */
  async getNotificationPublicKey(appAccessToken: string, keyId: string): Promise<EbayPublicKey> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}/commerce/notification/v1/public_key/${keyId}`, {
      headers: { Authorization: `Bearer ${appAccessToken}` },
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    return res.json() as Promise<EbayPublicKey>;
  }

  /**
   * Subscribes this seller's connected eBay account to Platform Notifications (the legacy
   * Trading API's push-notification system, distinct from -- and older than -- the REST
   * Commerce Notification API used by createNotificationDestination/Subscription above) for
   * the FixedPriceTransaction event: eBay pushes a notification the moment a buyer completes
   * a fixed-price purchase, rather than this app having to poll for it.
   *
   * Requires this application's App ID to be allow-listed by eBay for OAuth-based Platform
   * Notifications delivery (the X-EBAY-API-IAF-TOKEN header below) -- see
   * https://developer.ebay.com/api-docs/static/oauth-trad-apis.html. Without that
   * whitelisting, eBay rejects this call; request it via Developer Technical Support first.
   *
   * X-EBAY-API-COMPATIBILITY-LEVEL: pinned to a version confirmed to accept this call as of
   * this writing -- re-verify against developer.ebay.com/api-docs/user-guides before raising
   * it, since a too-old value can also be rejected once eBay retires support for it.
   */
  async subscribeToFixedPriceTransactionNotifications(
    userAccessToken: string,
    endpointUrl: string,
    alertEmail: string,
  ): Promise<void> {
    const body = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<SetNotificationPreferencesRequest xmlns="urn:ebay:apis:eBLBaseComponents">',
      "  <ApplicationDeliveryPreferences>",
      "    <ApplicationEnable>Enable</ApplicationEnable>",
      `    <ApplicationURL>${escapeXml(endpointUrl)}</ApplicationURL>`,
      "    <AlertEnable>Enable</AlertEnable>",
      `    <AlertEmail>mailto://${escapeXml(alertEmail)}</AlertEmail>`,
      "    <DeviceType>Platform</DeviceType>",
      "  </ApplicationDeliveryPreferences>",
      "  <UserDeliveryPreferenceArray>",
      "    <NotificationEnable>",
      "      <EventType>FixedPriceTransaction</EventType>",
      "      <EventEnable>Enable</EventEnable>",
      "    </NotificationEnable>",
      "  </UserDeliveryPreferenceArray>",
      "</SetNotificationPreferencesRequest>",
    ].join("\n");

    const res = await fetchWithRetry(`${this.apiBaseUrl}/ws/api.dll`, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml",
        "X-EBAY-API-COMPATIBILITY-LEVEL": "1193",
        "X-EBAY-API-CALL-NAME": "SetNotificationPreferences",
        "X-EBAY-API-SITEID": "0",
        "X-EBAY-API-IAF-TOKEN": userAccessToken,
      },
      body,
    });
    const text = await res.text();
    if (!res.ok || /<Ack>Failure<\/Ack>/.test(text)) {
      throw new EbayApiError(res.status, text);
    }
  }

  /**
   * Looks up real eBay category IDs for a free-text query via the Taxonomy API, so category
   * selection is a verified lookup rather than a guessed number.
   */
  async suggestCategories(
    appAccessToken: string,
    query: string,
  ): Promise<Array<{ ebayCategoryId: string; label: string; path: string }>> {
    const res = await fetchWithRetry(
      `${this.apiBaseUrl}/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=${encodeURIComponent(query)}`,
      { headers: { Authorization: `Bearer ${appAccessToken}` } },
    );
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const json = (await res.json()) as {
      categorySuggestions?: Array<{
        category: { categoryId: string; categoryName: string };
        categoryTreeNodeAncestors?: Array<{ categoryName: string; categoryTreeNodeLevel?: number }>;
      }>;
    };
    return (json.categorySuggestions ?? []).map((s) => ({
      ebayCategoryId: s.category.categoryId,
      label: s.category.categoryName,
      // Root first ("Clothing, Shoes & Accessories > Men > Men's Clothing"): lets the V14.4 rule
      // engine check that a suggestion is the department the title names.
      path: [...(s.categoryTreeNodeAncestors ?? [])]
        .sort((a, b) => (a.categoryTreeNodeLevel ?? 0) - (b.categoryTreeNodeLevel ?? 0))
        .map((a) => a.categoryName)
        .join(" > "),
    }));
  }

  /**
   * Real, per-category required item-specifics (eBay's own "Item Specifics" requirements),
   * used to verify an AI-drafted listing's aspects are actually publishable before spending
   * a publish attempt on it, instead of only discovering a missing one from a live 400.
   */
  async getRequiredItemAspects(appAccessToken: string, categoryId: string): Promise<string[]> {
    return (await this.getItemAspectSpecs(appAccessToken, categoryId)).filter((a) => a.required).map((a) => a.name);
  }

  /**
   * The same eBay call, with each aspect's details: required or not, whether eBay accepts
   * only its own values (SELECTION_ONLY), and the values. Used to fill a required aspect from
   * a value the merchant's text names, and to offer the merchant eBay's list.
   */
  async getItemAspectSpecs(appAccessToken: string, categoryId: string): Promise<ItemAspectSpec[]> {
    const res = await fetchWithRetry(
      `${this.apiBaseUrl}/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category?category_id=${encodeURIComponent(categoryId)}`,
      { headers: { Authorization: `Bearer ${appAccessToken}` } },
    );
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const json = (await res.json()) as {
      aspects?: Array<{
        localizedAspectName: string;
        aspectConstraint?: { aspectRequired?: boolean; aspectMode?: string; itemToAspectCardinality?: string };
        aspectValues?: Array<{ localizedValue?: string }>;
      }>;
    };
    return (json.aspects ?? []).map((a) => ({
      name: a.localizedAspectName,
      required: a.aspectConstraint?.aspectRequired === true,
      selectionOnly: a.aspectConstraint?.aspectMode === "SELECTION_ONLY",
      multi: a.aspectConstraint?.itemToAspectCardinality === "MULTI",
      // Bounded: some categories list thousands (e.g. models); the first ones are eBay's most used.
      values: (a.aspectValues ?? [])
        .map((v) => v.localizedValue)
        .filter((v): v is string => typeof v === "string" && v.length > 0)
        .slice(0, MAX_ASPECT_VALUES),
    }));
  }

  /**
   * Real, per-category allowed condition values (eBay's Sell Metadata API) -- some
   * categories (e.g. fine jewelry) only support a subset of the generic ConditionEnum,
   * and publishing an unsupported one fails with errorId 25059. Never guess; verify.
   */
  async getConditionPolicies(
    appAccessToken: string,
    categoryId: string,
  ): Promise<Array<{ conditionId: string; conditionDescription: string; needsDetails: boolean }>> {
    const marketplaceId = this.config.marketplaceId ?? "EBAY_US";
    const res = await fetchWithRetry(
      `${this.apiBaseUrl}/sell/metadata/v1/marketplace/${marketplaceId}/get_item_condition_policies?filter=categoryIds:{${encodeURIComponent(categoryId)}}`,
      { headers: { Authorization: `Bearer ${appAccessToken}` } },
    );
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const json = (await res.json()) as {
      itemConditionPolicies?: Array<{
        itemConditions?: Array<{
          conditionId: string;
          conditionDescription: string;
          conditionDescriptors?: Array<{ conditionDescriptorConstraint?: { usage?: string } }>;
        }>;
      }>;
    };
    return (json.itemConditionPolicies?.[0]?.itemConditions ?? []).map((c) => ({
      conditionId: c.conditionId,
      conditionDescription: c.conditionDescription,
      // eBay returns `usage` only for a descriptor the condition cannot be listed without
      // (trading cards: the card's grade).
      needsDetails: (c.conditionDescriptors ?? []).some((d) => Boolean(d.conditionDescriptorConstraint?.usage)),
    }));
  }

  private async requestToken(extra: Record<string, string>): Promise<OAuthTokenSet> {
    const basicAuth = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64");
    const body = new URLSearchParams(extra);
    const res = await fetchWithRetry(`${this.apiBaseUrl}/identity/v1/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basicAuth}`,
      },
      body,
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const json = (await res.json()) as EbayTokenResponse;
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      expiresAt: new Date(Date.now() + json.expires_in * 1000),
      scope: EBAY_OAUTH_SCOPES.join(" "),
    };
  }

  private async authedFetch(accessToken: string, path: string, init?: RequestInit): Promise<Response> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "Content-Language": "en-US",
        "Accept-Language": "en-US",
        ...init?.headers,
      },
    });
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    return res;
  }

  async listProducts(accessToken: string, params: ListProductsParams): Promise<ListProductsResult> {
    const limit = 100;
    const offset = params.cursor ? Number(params.cursor) : 0;
    const res = await this.authedFetch(
      accessToken,
      `/sell/inventory/v1/inventory_item?limit=${limit}&offset=${offset}`,
    );
    const json = (await res.json()) as { inventoryItems: EbayInventoryItem[] };
    return {
      items: json.inventoryItems.map(mapEbayInventoryItem),
      nextCursor: json.inventoryItems.length === limit ? String(offset + limit) : undefined,
    };
  }

  async getProduct(accessToken: string, externalId: string): Promise<ExternalProduct | null> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}/sell/inventory/v1/inventory_item/${externalId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    return mapEbayInventoryItem((await res.json()) as EbayInventoryItem);
  }

  /**
   * Whether this SKU's listing is still on eBay (one GET). From eBay's own definitions: offer
   * status UNPUBLISHED is not a listing, and a published offer's listingStatus is ENDED ("has
   * ended") or EBAY_ENDED ("eBay customer service has administratively ended" it). OUT_OF_STOCK
   * is "still active". INACTIVE, any other value and a SKU without an offer are "unknown".
   * listingOnHold ("on hold due to an eBay policy violation") is returned only while it is true.
   */
  async getListingState(accessToken: string, sku: string): Promise<{ state: ChannelListingState; priceUsdCents: number | null }> {
    const offers = await this.findOffers(accessToken, sku);
    const states = offers.map(offerState);
    // An auction and a fixed-price offer can share a SKU: ended only when every one has.
    const order: ChannelListingState[] = ["on_hold", "live", "unknown", "ended_by_ebay", "ended_by_seller"];
    const onSale = offers.filter(isOnEbay);
    return { state: order.find((s) => states.includes(s)) ?? "unknown", priceUsdCents: onSale.length === 1 ? fixedPriceUsdCents(onSale[0]!) : null };
  }

  /** Raw inventory_item payload (aspects included) — useful for debugging category-required-aspect errors. */
  async getRawInventoryItem(accessToken: string, sku: string): Promise<unknown> {
    const res = await this.authedFetch(accessToken, `/sell/inventory/v1/inventory_item/${sku}`);
    return res.json();
  }

  /** Raw offer payload (includes the public listingId once published) for a given SKU. */
  async getRawOffer(accessToken: string, sku: string): Promise<unknown> {
    const res = await this.authedFetch(accessToken, `/sell/inventory/v1/offer?sku=${sku}`);
    return res.json();
  }

  /**
   * The listing as eBay has it right now, read-only: two GETs (offer + inventory_item), no
   * writes. A 404 on either means "not there" rather than an error, the same way
   * findOfferId() treats eBay's bare 404 for a SKU that never had an offer.
   */
  async getListingSnapshot(accessToken: string, sku: string): Promise<EbayListingSnapshot> {
    const notFoundAsNull = async <T>(path: string): Promise<T | null> => {
      try {
        return (await (await this.authedFetch(accessToken, path)).json()) as T;
      } catch (err) {
        if (err instanceof EbayApiError && err.status === 404) return null;
        throw err;
      }
    };
    const encoded = encodeURIComponent(sku);
    const [offers, item] = await Promise.all([
      notFoundAsNull<EbayOffersResponse>(`/sell/inventory/v1/offer?sku=${encoded}`),
      notFoundAsNull<EbayInventoryItem>(`/sell/inventory/v1/inventory_item/${encoded}`),
    ]);
    const offer = offers?.offers?.[0];
    const listingId = offer?.listing?.listingId ?? null;
    const listedPrice = offer?.pricingSummary?.price;
    const site = this.apiBaseUrl === EBAY_API_SANDBOX_HOST ? "https://sandbox.ebay.com" : "https://www.ebay.com";
    return {
      listingId,
      pageUrl: listingId ? `${site}/itm/${encodeURIComponent(listingId)}` : null,
      offerStatus: offer?.status ?? null,
      imageUrls: item?.product?.imageUrls ?? [],
      price: listedPrice && Number.isFinite(Number(listedPrice.value)) ? { cents: Math.round(Number(listedPrice.value) * 100), currency: listedPrice.currency } : null,
    };
  }

  /**
   * The seller's live listings, 200 a page (Trading API GetMyeBaySelling; read only). Unlike the
   * Inventory API's list, this includes listings made on eBay's own site. eBay: "The traditional
   * APIs do not use OAuth scopes", so the token shops already gave is enough.
   */
  async listActiveSiteListings(userAccessToken: string, page = 1): Promise<{ listings: EbaySiteListing[]; total: number; pages: number }> {
    const body = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<GetMyeBaySellingRequest xmlns="urn:ebay:apis:eBLBaseComponents">',
      "  <ActiveList>",
      "    <Include>true</Include>",
      `    <Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>${Math.max(1, Math.trunc(page))}</PageNumber></Pagination>`,
      "  </ActiveList>",
      "  <HideVariations>true</HideVariations>",
      "</GetMyeBaySellingRequest>",
    ].join("\n");
    const res = await fetchWithRetry(`${this.apiBaseUrl}/ws/api.dll`, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml",
        "X-EBAY-API-COMPATIBILITY-LEVEL": "1193",
        "X-EBAY-API-CALL-NAME": "GetMyeBaySelling",
        "X-EBAY-API-SITEID": "0",
        "X-EBAY-API-IAF-TOKEN": userAccessToken,
      },
      body,
    });
    const text = await res.text();
    // Only a stated success counts: anything else must not read as "no listings".
    if (!res.ok || !/<Ack>(Success|Warning)<\/Ack>/.test(text)) throw new EbayApiError(res.status, text);
    const site = this.apiBaseUrl === EBAY_API_SANDBOX_HOST ? "https://sandbox.ebay.com" : "https://www.ebay.com";
    const active = xmlText(text, "ActiveList", false) ?? "";
    const listings = [...active.matchAll(/<Item>([\s\S]*?)<\/Item>/g)].flatMap(([, item]) => {
      const itemId = xmlText(item!, "ItemID");
      if (!itemId) return [];
      const price = /<CurrentPrice currencyID="([A-Z]{3})">([\d.]+)<\/CurrentPrice>/.exec(item!);
      const available = Number(xmlText(item!, "QuantityAvailable") ?? NaN);
      const image = xmlText(item!, "GalleryURL");
      return [
        {
          itemId,
          title: xmlText(item!, "Title") ?? "",
          sku: xmlText(item!, "SKU"),
          price: price ? { cents: Math.round(Number(price[2]) * 100), currency: price[1]! } : null,
          quantityAvailable: Number.isInteger(available) ? available : null,
          imageUrl: image ? image.replace(/^http:/, "https:") : null,
          pageUrl: `${site}/itm/${encodeURIComponent(itemId)}`,
        },
      ];
    });
    // eBay leaves the container out when the seller has no live listing.
    const total = Number(xmlText(active, "TotalNumberOfEntries") ?? listings.length);
    const pages = Number(xmlText(active, "TotalNumberOfPages") ?? (listings.length > 0 ? 1 : 0));
    return { listings, total, pages };
  }

  /**
   * Whether a listing has buyers eBay lets the seller send an offer to (Negotiation API
   * findEligibleItems; read only). eBay does not say how many. Null = not found within the
   * pages read, so not known.
   */
  async hasInterestedBuyers(accessToken: string, listingId: string): Promise<boolean | null> {
    const limit = 200;
    for (let page = 0; page < 10; page++) {
      const res = await this.authedFetch(accessToken, `/sell/negotiation/v1/find_eligible_items?limit=${limit}&offset=${page * limit}`, {
        headers: { "X-EBAY-C-MARKETPLACE-ID": this.config.marketplaceId ?? "EBAY_US" },
      });
      if (res.status === 204) return false;
      const json = (await res.json()) as { eligibleItems?: Array<{ listingId?: string }>; next?: string };
      if (json.eligibleItems?.some((i) => i.listingId === listingId)) return true;
      if (!json.next) return false;
    }
    return null;
  }

  /**
   * Sends a discounted price to every buyer interested in one listing (Negotiation API
   * sendOfferToInterestedBuyers). Reaches real buyers and cannot be taken back here, so it is
   * only called on the seller's press; never retried. eBay fixes the duration at 2 days.
   * Returns how many offers eBay says it made.
   */
  async sendOfferToInterestedBuyers(
    accessToken: string,
    offer: { listingId: string; priceCents: number; currency: string; message: string },
  ): Promise<{ offers: number }> {
    const res = await this.authedFetch(accessToken, "/sell/negotiation/v1/send_offer_to_interested_buyers", {
      method: "POST",
      headers: { "X-EBAY-C-MARKETPLACE-ID": this.config.marketplaceId ?? "EBAY_US" },
      body: JSON.stringify({
        allowCounterOffer: false,
        message: offer.message,
        offerDuration: { unit: "DAY", value: 2 },
        offeredItems: [{ listingId: offer.listingId, quantity: 1, price: { value: (offer.priceCents / 100).toFixed(2), currency: offer.currency } }],
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { offers?: unknown[] };
    return { offers: json.offers?.length ?? 0 };
  }

  /**
   * Diagnostic-only: runs the same inventory_item/offer lookups createListing() does, but
   * never throws on a non-2xx response -- captures the status and body of each step instead,
   * so a "why won't this SKU publish" investigation can see exactly which eBay call is
   * failing and with what, rather than only the first error swallowing the rest.
   */
  async debugOfferState(accessToken: string, sku: string): Promise<Record<string, unknown>> {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "Content-Language": "en-US",
      "Accept-Language": "en-US",
    };
    const step = async (path: string) => {
      const res = await fetchWithRetry(`${this.apiBaseUrl}${path}`, { headers });
      const body = await res.text();
      return { status: res.status, body };
    };
    return {
      inventoryItem: await step(`/sell/inventory/v1/inventory_item/${sku}`),
      offersBySku: await step(`/sell/inventory/v1/offer?sku=${sku}`),
    };
  }

  /**
   * Diagnostic-only: eBay's own Account API answer for "what's actually missing" behind a
   * SELLING_PRIVILEGE_REQUIRED (errorId 25002) block, which Seller Hub's task list can show
   * as fully complete while the Third-Party API listing path still rejects every publish.
   * Never throws on a non-2xx -- a seller who isn't even in the payments program for this
   * marketplace gets a 404 here, which is itself diagnostic information, not a failure.
   */
  async getPaymentsProgramOnboarding(
    accessToken: string,
    paymentsProgramType = "EBAY_PAYMENTS",
  ): Promise<Record<string, unknown>> {
    const marketplaceId = this.config.marketplaceId ?? "EBAY_US";
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "Content-Language": "en-US",
      "Accept-Language": "en-US",
    };
    const res = await fetchWithRetry(
      `${this.apiBaseUrl}/sell/account/v1/payments_program/${marketplaceId}/payments_program/${paymentsProgramType}`,
      { headers },
    );
    const body = await res.text();
    return { marketplaceId, paymentsProgramType, status: res.status, body };
  }

  /**
   * Puts one photo on eBay's own picture servers (EPS) and returns the URL to list it with.
   * Media API v1_beta createImageFromFile (developer.ebay.com, checked 2026-12-20):
   * POST /commerce/media/v1_beta/image/create_image_from_file, multipart/form-data with the
   * file in the part named "image", scope sell.inventory, 201 with { imageUrl, expirationDate }
   * in the body. eBay keeps an image that is not used in a listing only until expirationDate.
   * For a listing made here without BASE ("eBay のみ"), so eBay never depends on another
   * site's copy of the photo. Not retried: a lost answer leaves at most one unused image,
   * which eBay lets expire.
   */
  async uploadImage(accessToken: string, image: Uint8Array, mimeType: string, fileName: string): Promise<{ imageUrl: string; expiresAt: string | null }> {
    const form = new FormData();
    form.append("image", new Blob([image], { type: mimeType }), fileName);
    const res = await fetchWithRetry(
      `${this.apiBaseUrl}/commerce/media/v1_beta/image/create_image_from_file`,
      // No Content-Type here: the multipart boundary is set from the form.
      { method: "POST", headers: { Authorization: `Bearer ${accessToken}` }, body: form },
      { timeoutMs: 60_000 },
    );
    if (!res.ok) throw new EbayApiError(res.status, await res.text());
    const body = (await res.json()) as { imageUrl?: unknown; expirationDate?: unknown };
    if (typeof body.imageUrl !== "string" || !body.imageUrl.startsWith("https://")) {
      throw new Error("eBay accepted the photo but returned no picture URL");
    }
    return { imageUrl: body.imageUrl, expiresAt: typeof body.expirationDate === "string" ? body.expirationDate : null };
  }

  /**
   * What eBay would charge for listing one offer that is not published yet (Inventory API
   * getListingFees, scope sell.inventory, checked 2026-12-27). Fees on a sale are not in it.
   * ListingFee is the total of the others, as in the AddFixedPriceItem sample of eBay's
   * reference (50 + 4 + 5 + 5 = 64). Null when eBay does not say, or not in US dollars.
   */
  async getListingFeeUsdCents(accessToken: string, offerId: string): Promise<number | null> {
    const res = await this.authedFetch(accessToken, `/sell/inventory/v1/offer/get_listing_fees`, {
      method: "POST",
      body: JSON.stringify({ offers: [{ offerId }] }),
    });
    const json = (await res.json()) as { feeSummaries?: Array<{ fees?: Array<{ feeType?: string; amount?: { value?: string; currency?: string } }> }> };
    const fees = (json.feeSummaries ?? []).flatMap((s) => s.fees ?? []);
    const total = fees.filter((f) => f.feeType === "ListingFee");
    const counted = total.length > 0 ? total : fees;
    const cents = counted.map((f) => (f.amount?.currency === "USD" && f.amount.value ? Math.round(Number(f.amount.value) * 100) : NaN));
    if (cents.length === 0 || cents.some((c) => !Number.isFinite(c))) return null;
    return cents.reduce((a, b) => a + b, 0);
  }

  async createListing(accessToken: string, input: CreateListingInput): Promise<{ externalId: string; listingFeeUsdCents?: number }> {
    await this.authedFetch(accessToken, `/sell/inventory/v1/inventory_item/${input.sku}`, {
      method: "PUT",
      body: JSON.stringify({
        availability: { shipToLocationAvailability: { quantity: input.quantity } },
        condition: input.condition,
        product: {
          title: input.titleEn,
          description: input.descriptionHtmlEn,
          imageUrls: input.images,
          aspects: toAspects(input.itemSpecifics),
        },
      }),
    });

    // Never mixed: a location or policy of another account means nothing to this seller's eBay.
    const seller = input.ebay ?? this.config;
    const offerBody = {
      sku: input.sku,
      marketplaceId: this.config.marketplaceId ?? "EBAY_US",
      format: "FIXED_PRICE",
      categoryId: input.categoryId,
      listingDescription: input.descriptionHtmlEn,
      pricingSummary: { price: { value: input.priceUsd.toFixed(2), currency: "USD" } },
      merchantLocationKey: seller.merchantLocationKey,
      listingPolicies: {
        fulfillmentPolicyId: seller.fulfillmentPolicyId,
        paymentPolicyId: seller.paymentPolicyId,
        returnPolicyId: seller.returnPolicyId,
      },
    };

    // A prior attempt (e.g. one that failed at the publish step) may have already created
    // the offer for this SKU — eBay rejects a second POST with "Offer entity already
    // exists", so reuse it via PUT instead of blindly creating a new one every retry.
    const existing = await this.findOffer(accessToken, input.sku);
    let offerId = existing?.offerId;
    if (existing) {
      await this.authedFetch(accessToken, `/sell/inventory/v1/offer/${offerId}`, {
        method: "PUT",
        body: JSON.stringify(offerBody),
      });
    } else {
      const offerRes = await this.authedFetch(accessToken, `/sell/inventory/v1/offer`, {
        method: "POST",
        body: JSON.stringify(offerBody),
      });
      ({ offerId } = (await offerRes.json()) as { offerId: string });
    }

    // An earlier attempt was published and its answer never got here (the request timed out, or
    // the result could not be saved). The offer PUT above has already revised that listing.
    if (existing && isOnEbay(existing)) return { externalId: input.sku };

    let fee: number | null = null;
    if (input.maxListingFeeUsdCents !== undefined) {
      // Asked, not guessed. When eBay does not answer, the listing goes on as it always has.
      fee = await this.getListingFeeUsdCents(accessToken, offerId!).catch(() => null);
      if (fee !== null && fee > input.maxListingFeeUsdCents) throw new ListingFeeTooHighError(fee);
    }

    try {
      await this.authedFetch(accessToken, `/sell/inventory/v1/offer/${offerId}/publish`, {
        method: "POST",
      });
    } catch (err) {
      // eBay refused it: it is not listed. No answer, or a fault on eBay's side, leaves that
      // open, and a listing nobody here knows of would keep selling stock that is gone.
      if (err instanceof EbayApiError && err.status < 500) throw err;
      const listed = await this.findOffers(accessToken, input.sku).then((offers) => offers.some((o) => o.offerId === offerId && isOnEbay(o)), () => false);
      if (!listed) throw err;
    }

    return { externalId: input.sku, ...(fee !== null ? { listingFeeUsdCents: fee } : {}) };
  }

  /**
   * eBay's Inventory API has no PATCH on inventory_item -- only GET, PUT
   * (createOrReplaceInventoryItem), and DELETE (confirmed against eBay's own current API
   * reference; there is no partial-update method for this resource). PUT is a full
   * replace, not a merge -- any field omitted from the body is cleared, not left as-is
   * (confirmed live: an update that only touched quantity had silently wiped the listing's
   * required "Type" aspect, breaking republish with errorId 25002). So every write to this
   * resource -- setInventory included, which used to send a bare PATCH the real API would
   * reject -- goes through this same fetch-current-then-full-replace path, changing only
   * the fields actually passed in `overrides`.
   *
   * Returns the exact pre-update body (a full no-op restore of what was just overwritten),
   * so a caller that also modifies the offer afterward (see updateListing) can roll
   * this content half back if that second call fails. A quantity sent along stays as sent:
   * going back to the earlier number could put an item that has just sold on sale again.
   */
  private async replaceInventoryItemPreservingFields(
    accessToken: string,
    externalId: string,
    overrides: {
      quantity?: number;
      condition?: string;
      titleEn?: string;
      descriptionHtmlEn?: string;
      images?: string[];
      itemSpecifics?: Record<string, string | null>;
      mergeItemSpecifics?: boolean;
    },
  ): Promise<{ priorBody: Record<string, unknown> }> {
    const currentRes = await this.authedFetch(accessToken, `/sell/inventory/v1/inventory_item/${externalId}`);
    const current = (await currentRes.json()) as Partial<EbayInventoryItem> & EbayItemWritableFields;
    const pickup = current.availability?.pickupAtLocationAvailability;
    const body = (over: typeof overrides) => {
      const condition = over.condition ?? current.condition;
      return {
        availability: {
          ...(pickup ? { pickupAtLocationAvailability: pickup } : {}),
          shipToLocationAvailability: { quantity: over.quantity ?? current.availability?.shipToLocationAvailability?.quantity ?? 0 },
        },
        condition,
        // The seller's own note on the condition, and a trading card's grade: only true of the
        // condition they were written for.
        ...(condition === current.condition
          ? { conditionDescription: current.conditionDescription, conditionDescriptors: current.conditionDescriptors }
          : {}),
        packageWeightAndSize: current.packageWeightAndSize,
        product: {
          ...current.product, // brand, mpn, upc, subtitle, videos: not this service's, never to be cleared
          title: over.titleEn ?? current.product?.title,
          description: over.descriptionHtmlEn ?? current.product?.description,
          imageUrls: over.images ?? current.product?.imageUrls,
          aspects: over.itemSpecifics ? { ...(over.mergeItemSpecifics ? current.product?.aspects : {}), ...toAspects(over.itemSpecifics) } : current.product?.aspects,
        },
      };
    };
    const priorBody = body({ quantity: overrides.quantity });
    await this.authedFetch(accessToken, `/sell/inventory/v1/inventory_item/${externalId}`, {
      method: "PUT",
      body: JSON.stringify(body(overrides)),
    });
    return { priorBody };
  }

  async updateListing(accessToken: string, externalId: string, input: UpdateListingInput): Promise<void> {
    const { quantity, ...rest } = input;
    if (quantity !== undefined && Object.values(rest).every((v) => v === undefined)) {
      await this.setInventory(accessToken, externalId, quantity);
      return;
    }

    let contentPutApplied = false;
    let priorInventoryItemBody: Record<string, unknown> | undefined;

    if (
      input.titleEn !== undefined ||
      input.descriptionHtmlEn !== undefined ||
      input.images !== undefined ||
      input.quantity !== undefined ||
      input.condition !== undefined ||
      input.itemSpecifics !== undefined
    ) {
      const { priorBody } = await this.replaceInventoryItemPreservingFields(accessToken, externalId, {
        quantity: input.quantity,
        condition: input.condition,
        titleEn: input.titleEn,
        descriptionHtmlEn: input.descriptionHtmlEn,
        images: input.images,
        itemSpecifics: input.itemSpecifics,
        mergeItemSpecifics: input.mergeItemSpecifics,
      });
      priorInventoryItemBody = priorBody;
      contentPutApplied = true;
    }

    if (input.priceUsd !== undefined || input.descriptionHtmlEn !== undefined || input.quantity !== undefined) {
      try {
        await this.replaceOfferPreservingFields(accessToken, externalId, {
          priceUsd: input.priceUsd,
          descriptionHtmlEn: input.descriptionHtmlEn,
          quantity: input.quantity,
        });
      } catch (err) {
        if (!contentPutApplied || !priorInventoryItemBody) throw err; // nothing was applied, nothing to roll back
        await this.authedFetch(accessToken, `/sell/inventory/v1/inventory_item/${externalId}`, {
          method: "PUT",
          body: JSON.stringify(priorInventoryItemBody),
        });
        throw new EbayPartialUpdateRolledBackError(err as Error);
      }
    }
  }

  /**
   * The price and the description a buyer sees live on the offer, and eBay's updateOffer "does a
   * complete replacement of the existing offer object, so all fields that make up the current
   * offer object are required, regardless of whether their values changed" (category, policies,
   * location and, for a published offer, listingDescription). So the offer is read, changed
   * and sent back whole. Nothing is sent when eBay already has these values: each send counts
   * toward eBay's 250 revisions a day per listing.
   *
   * availableQuantity is left out unless the quantity itself is being changed, as in
   * createListing: eBay then uses the inventory item's quantity. Sending back the number read
   * here could undo a sale made meanwhile.
   */
  private async replaceOfferPreservingFields(
    accessToken: string,
    sku: string,
    change: { priceUsd?: number; descriptionHtmlEn?: string; quantity?: number },
  ): Promise<void> {
    const current = await this.findOffer(accessToken, sku);
    if (!current) return;
    const currentPrice = current.pricingSummary?.price;
    const price = change.priceUsd === undefined ? currentPrice : { value: change.priceUsd.toFixed(2), currency: "USD" };
    const listingDescription = change.descriptionHtmlEn ?? current.listingDescription;
    const samePrice = price === currentPrice || (Number(currentPrice?.value) === Number(price?.value) && currentPrice?.currency === price?.currency);
    const limit = current.availableQuantity;
    const newLimit = change.quantity !== undefined && limit !== undefined && limit !== change.quantity ? change.quantity : undefined;
    if (samePrice && listingDescription === current.listingDescription && newLimit === undefined) return;

    const body: Record<string, unknown> = {};
    for (const field of OFFER_WRITABLE_FIELDS) if (current[field] !== undefined) body[field] = current[field];
    body.pricingSummary = { ...current.pricingSummary, price };
    body.listingDescription = listingDescription;
    if (change.quantity !== undefined && limit !== undefined) body.availableQuantity = change.quantity;
    await this.authedFetch(accessToken, `/sell/inventory/v1/offer/${current.offerId}`, { method: "PUT", body: JSON.stringify(body) });
  }

  async delistProduct(accessToken: string, externalId: string): Promise<void> {
    const offerId = await this.findOfferId(accessToken, externalId);
    if (offerId) {
      await this.authedFetch(accessToken, `/sell/inventory/v1/offer/${offerId}/withdraw`, { method: "POST" });
    }
  }

  /**
   * eBay's guide: "when updating the quantity of an item, it must be updated at both the
   * inventory item and offer level", and the listing shows the smaller of the two. One
   * bulkUpdatePriceQuantity changes both, and nothing else about the item.
   *
   * When eBay refuses that request, the inventory item alone is changed the older way: a sold
   * item must stop selling, and the smaller number is the one that counts.
   */
  async setInventory(accessToken: string, externalId: string, quantity: number): Promise<void> {
    try {
      await this.bulkSetQuantity(accessToken, externalId, quantity);
    } catch (err) {
      const refused = err instanceof EbayApiError && err.status >= 400 && err.status < 500 && ![401, 403, 429].includes(err.status);
      if (!refused) throw err;
      console.warn(`eBay refused the bulk quantity update, changing the inventory item instead: ${err.message.slice(0, 500)}`);
      await this.replaceInventoryItemPreservingFields(accessToken, externalId, { quantity });
    }
  }

  private async bulkSetQuantity(accessToken: string, sku: string, quantity: number): Promise<void> {
    // "This call is not designed to work with unpublished offers", and an auction has no
    // availableQuantity: those are left to the inventory item's number.
    const offers = (await this.findOffers(accessToken, sku)).filter((o) => o.status === "PUBLISHED" && o.format !== "AUCTION");
    const res = await this.authedFetch(accessToken, `/sell/inventory/v1/bulk_update_price_quantity`, {
      method: "POST",
      body: JSON.stringify({
        requests: [
          {
            sku,
            shipToLocationAvailability: { quantity },
            ...(offers.length > 0 ? { offers: offers.map((o) => ({ offerId: o.offerId, availableQuantity: quantity })) } : {}),
          },
        ],
      }),
    });
    // The request can succeed (200 or 207) while eBay refuses what is in it.
    const { responses = [] } = (await res.json()) as { responses?: Array<{ statusCode?: number; errors?: unknown[] }> };
    const failed = responses.find((r) => (r.statusCode ?? 200) >= 400 || (r.errors?.length ?? 0) > 0);
    if (failed) throw new EbayApiError(failed.statusCode && failed.statusCode >= 400 ? failed.statusCode : 400, JSON.stringify({ errors: failed.errors ?? [] }));
  }

  async getInventory(accessToken: string, externalId: string): Promise<number | null> {
    const product = await this.getProduct(accessToken, externalId);
    return product?.quantity ?? null;
  }

  /**
   * Whether these orders were cancelled, sent, or a cancellation was asked for, their fees and refunds (getOrders with
   * orderIds: at most 50 per call, per eBay's reference; other query parameters are ignored
   * then). Orders eBay does not return are left out of the answer.
   */
  async getOrderCancelStates(accessToken: string, orderIds: readonly string[]): Promise<Map<string, EbayOrderCancelState>> {
    if (orderIds.length === 0) return new Map();
    if (orderIds.length > 50) throw new Error("eBay getOrders takes at most 50 orderIds");
    const res = await this.authedFetch(accessToken, `/sell/fulfillment/v1/order?orderIds=${orderIds.map(encodeURIComponent).join(",")}`);
    const json = (await res.json()) as EbayOrdersResponse;
    const out = new Map<string, EbayOrderCancelState>();
    for (const order of json.orders ?? []) {
      const status = order.cancelStatus ?? {};
      const cancelled = Boolean(status.cancelledDate);
      const requested = !cancelled && Boolean(status.cancelState) && status.cancelState !== "NONE_REQUESTED";
      const shippedItemIds = cancelled ? [] : order.lineItems.filter((l) => l.quantity === 1 && l.lineItemFulfillmentStatus === "FULFILLED").map((l) => l.lineItemId);
      const fees = feeUsdCentsByItem(order);
      const refunds = refundUsdCentsByItem(order);
      out.set(order.orderId, {
        cancelled,
        requested,
        shippedItemIds,
        ...(fees ? { feeUsdCentsByItem: fees } : {}),
        ...(refunds ? { refundUsdCentsByItem: refunds } : {}),
      });
    }
    return out;
  }

  /**
   * The delivery address of one order (Fulfillment getOrder), read when the seller asks for
   * it. It is the buyer's personal data: callers show it and do not store or log it.
   */
  async getOrderShipTo(accessToken: string, orderId: string): Promise<EbayOrderShipTo> {
    const res = await this.authedFetch(accessToken, `/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}`);
    return shipToOf((await res.json()) as RawOrderShipTo);
  }

  /**
   * The same for up to 50 orders in one call, with eBay's ship-by date. Orders eBay does not
   * return are left out. The buyers' personal data, as in getOrderShipTo: never store or log it.
   */
  async getOrdersToShip(accessToken: string, orderIds: readonly string[]): Promise<Map<string, EbayOrderToShip>> {
    if (orderIds.length === 0) return new Map();
    if (orderIds.length > 50) throw new Error("eBay getOrders takes at most 50 orderIds");
    const res = await this.authedFetch(accessToken, `/sell/fulfillment/v1/order?orderIds=${orderIds.map(encodeURIComponent).join(",")}`);
    const json = (await res.json()) as {
      orders?: Array<RawOrderShipTo & { orderId: string; lineItems?: Array<{ lineItemFulfillmentStatus?: string; lineItemFulfillmentInstructions?: { shipByDate?: string } }> }>;
    };
    const out = new Map<string, EbayOrderToShip>();
    for (const order of json.orders ?? []) {
      const times = (order.lineItems ?? [])
        .filter((l) => l.lineItemFulfillmentStatus !== "FULFILLED")
        .map((l) => Date.parse(l.lineItemFulfillmentInstructions?.shipByDate ?? ""))
        .filter((at) => !Number.isNaN(at));
      out.set(order.orderId, { ...shipToOf(order), shipBy: times.length > 0 ? new Date(Math.min(...times)).toISOString() : null });
    }
    return out;
  }

  async listRecentSales(accessToken: string, since: Date): Promise<SaleEvent[]> {
    // Fulfillment getOrders uses offset pagination. eBay raised the documented maximum
    // page size to 200 (Fulfillment API 1.19.10), so use that maximum to minimise API
    // calls while still exhausting every page. The API may return `total` and `next`;
    // we use `total` when present and fall back to page fullness for defensive
    // compatibility with older/simplified responses (including Sandbox fixtures).
    const pageLimit = 200;
    const maxPages = 100; // safety guard: at most 20,000 orders in one poll invocation
    const filter = encodeURIComponent(`creationdate:[${since.toISOString()}..]`);
    const seenOrderIds = new Set<string>();
    const orders: EbayOrder[] = [];
    let offset = 0;

    for (let page = 0; page < maxPages; page += 1) {
      const res = await this.authedFetch(
        accessToken,
        `/sell/fulfillment/v1/order?filter=${filter}&limit=${pageLimit}&offset=${offset}`,
      );
      const json = (await res.json()) as EbayOrdersResponse;
      const pageOrders = json.orders ?? [];

      for (const order of pageOrders) {
        if (seenOrderIds.has(order.orderId)) continue;
        seenOrderIds.add(order.orderId);
        orders.push(order);
      }

      const responseOffset = Number.isFinite(json.offset) ? Number(json.offset) : offset;
      const responseLimit = Number.isFinite(json.limit) && Number(json.limit) > 0 ? Number(json.limit) : pageLimit;
      const nextOffset = responseOffset + responseLimit;

      // Prefer eBay's total count when supplied. If it is absent, a short page is the
      // standard end-of-collection signal. `next` is advisory only; offset remains the
      // source of truth so we never follow an unexpected cross-host URL.
      if (typeof json.total === "number") {
        if (nextOffset >= json.total) break;
      } else if (!json.next && pageOrders.length < responseLimit) {
        break;
      }

      if (nextOffset <= offset) {
        throw new Error("eBay getOrders pagination did not advance the offset");
      }
      offset = nextOffset;

      if (page === maxPages - 1) {
        throw new Error(`eBay getOrders pagination exceeded safety limit of ${maxPages} pages`);
      }
    }

    return orders.flatMap((order) => {
      // Cancelled before it was ever seen here: takes no stock and needs no shipping.
      if (order.cancelStatus?.cancelledDate) return [];
      const shipToCountryCode = order.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo?.contactAddress?.countryCode;
      return order.lineItems.map((lineItem) => {
        // Without the tax eBay collects: that is only in it when TAX_BREAKDOWN is asked for. A sale
        // in another currency is left unpriced rather than silently treated as USD.
        const salePriceUsdCents = usdCentsOf(lineItem.total) ?? undefined;
        return {
          channel: "ebay" as const,
          externalProductId: lineItem.sku,
          title: lineItem.title,
          externalOrderId: order.orderId,
          externalLineItemId: lineItem.lineItemId,
          quantitySold: lineItem.quantity,
          occurredAt: new Date(order.creationDate),
          salePriceUsdCents,
          shipToCountryCode,
        };
      });
    });
  }

  /**
   * Marks a specific line item of an eBay order as shipped, with a tracking number eBay
   * then shows the buyer and counts toward this seller's own Seller Standards (tracking
   * upload rate). shippingCarrierCode is passed through exactly as given -- eBay accepts a
   * free-text carrier name here, not a fixed enum verified against this codebase, so this
   * platform never guesses at a carrier code it can't confirm without a live account.
   */
  async createShippingFulfillment(
    accessToken: string,
    orderId: string,
    lineItemId: string,
    quantity: number,
    trackingNumber: string,
    shippingCarrierCode: string,
  ): Promise<void> {
    await this.authedFetch(accessToken, `/sell/fulfillment/v1/order/${orderId}/shipping_fulfillment`, {
      method: "POST",
      body: JSON.stringify({
        lineItems: ebayLineItems(lineItemId, quantity),
        shippedDate: new Date().toISOString(),
        shippingCarrierCode: toEbayCarrierCode(shippingCarrierCode),
        trackingNumber: toEbayTrackingNumber(trackingNumber),
      }),
    });
  }

  /** Whether eBay already has this parcel for the order's line item (one GET). */
  async hasShippingFulfillment(accessToken: string, orderId: string, lineItemId: string, trackingNumber: string): Promise<boolean> {
    const res = await this.authedFetch(accessToken, `/sell/fulfillment/v1/order/${orderId}/shipping_fulfillment`);
    const { fulfillments = [] } = (await res.json()) as {
      fulfillments?: Array<{ shipmentTrackingNumber?: string; lineItems?: Array<{ lineItemId?: string }> }>;
    };
    const number = toEbayTrackingNumber(trackingNumber);
    const ours = ebayLineItems(lineItemId, 1).map((l) => l.lineItemId);
    return fulfillments.some(
      (f) => toEbayTrackingNumber(f.shipmentTrackingNumber ?? "") === number && (f.lineItems ?? []).some((l) => ours.includes(l.lineItemId ?? "")),
    );
  }

  /**
   * One-time seller onboarding step: registers the ship-from location that offers
   * reference via merchantLocationKey. Must exist before createListing can publish.
   */
  async createInventoryLocation(
    accessToken: string,
    merchantLocationKey: string,
    address: EbayInventoryLocationAddress,
  ): Promise<void> {
    await this.authedFetch(accessToken, `/sell/inventory/v1/location/${merchantLocationKey}`, {
      method: "POST",
      body: JSON.stringify({
        location: { address },
        locationTypes: ["WAREHOUSE"],
        merchantLocationStatus: "ENABLED",
      }),
    });
  }

  /**
   * Lists ship-from locations already registered on this eBay seller account --
   * confirmed live: a seller who set theirs up directly in eBay's own Seller Hub (rather
   * than through this platform's onboarding) already has one, and re-asking them for an
   * address to create a *second* one would just produce a duplicate. Callers should prefer
   * reusing an existing ENABLED location's key over creating a new one.
   */
  async listInventoryLocations(accessToken: string): Promise<EbayInventoryLocation[]> {
    const res = await this.authedFetch(accessToken, `/sell/inventory/v1/location?limit=100`);
    const json = (await res.json()) as { locations?: EbayInventoryLocation[] };
    return json.locations ?? [];
  }

  /**
   * The seller's own business policies on this marketplace, shortened to what a seller needs
   * to tell them apart (Account API getFulfillmentPolicies / getPaymentPolicies /
   * getReturnPolicies, marketplace_id required; sell.account or sell.account.readonly).
   * Read only: nothing is created or changed on eBay.
   */
  async listBusinessPolicies(accessToken: string): Promise<EbayBusinessPolicies> {
    const marketplaceId = encodeURIComponent(this.config.marketplaceId ?? "EBAY_US");
    const get = async <T>(kind: string): Promise<T> =>
      (await (await this.authedFetch(accessToken, `/sell/account/v1/${kind}?marketplace_id=${marketplaceId}`)).json()) as T;
    const [f, p, r] = await Promise.all([
      get<{ fulfillmentPolicies?: RawFulfillmentPolicy[] }>("fulfillment_policy"),
      get<{ paymentPolicies?: Array<{ paymentPolicyId: string; name: string; immediatePay?: boolean }> }>("payment_policy"),
      get<{ returnPolicies?: RawReturnPolicy[] }>("return_policy"),
    ]);
    const days = (d?: { value?: number; unit?: string }) => (d && d.unit === "DAY" && typeof d.value === "number" ? d.value : null);
    return {
      fulfillment: (f.fulfillmentPolicies ?? []).map((x) => ({
        id: x.fulfillmentPolicyId,
        name: x.name,
        handlingDays: days(x.handlingTime),
        services: shippingServicesOf(x),
      })),
      payment: (p.paymentPolicies ?? []).map((x) => ({ id: x.paymentPolicyId, name: x.name, immediatePay: x.immediatePay === true })),
      return: (r.returnPolicies ?? []).map((x) => ({
        id: x.returnPolicyId,
        name: x.name,
        accepted: x.returnsAccepted === true,
        periodDays: days(x.returnPeriod),
        buyerPaysReturn: x.returnShippingCostPayer === "BUYER",
      })),
    };
  }

  /** One shipping setting's ways of sending (Account API getFulfillmentPolicy). Read only. */
  async getShippingServices(accessToken: string, policyId: string): Promise<EbayShippingService[]> {
    const res = await this.authedFetch(accessToken, `/sell/account/v1/fulfillment_policy/${encodeURIComponent(policyId)}`);
    return shippingServicesOf((await res.json()) as RawFulfillmentPolicy);
  }

  /**
   * One-time seller onboarding step: opts the account into eBay's Business Policy
   * management, required before fulfillment/payment/return policies can be created.
   * Safe to call again if already opted in (eBay returns an error we ignore).
   */
  async optInToBusinessPolicies(accessToken: string): Promise<void> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}/sell/account/v1/program/opt_in`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ programType: "SELLING_POLICY_MANAGEMENT" }),
    });
    if (!res.ok && res.status !== 409) throw new EbayApiError(res.status, await res.text());
  }

  async createFulfillmentPolicy(accessToken: string, name: string): Promise<string> {
    try {
      const res = await this.authedFetch(accessToken, `/sell/account/v1/fulfillment_policy`, {
        method: "POST",
        body: JSON.stringify({
          name,
          marketplaceId: this.config.marketplaceId ?? "EBAY_US",
          categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES" }],
          handlingTime: { value: 3, unit: "DAY" },
          shippingOptions: [
            {
              optionType: "DOMESTIC",
              costType: "FLAT_RATE",
              shippingServices: [
                {
                  sortOrder: 1,
                  shippingCarrierCode: "USPS",
                  shippingServiceCode: "USPSPriority",
                  // This service's prices have the seller's shipping cost in them (profit-guard).
                  freeShipping: true,
                  shippingCost: { value: "0.0", currency: "USD" },
                },
              ],
            },
          ],
        }),
      });
      const json = (await res.json()) as { fulfillmentPolicyId: string };
      return json.fulfillmentPolicyId;
    } catch (err) {
      const existing = duplicatePolicyIdOf(err);
      if (existing) return existing;
      throw err;
    }
  }

  async createPaymentPolicy(accessToken: string, name: string): Promise<string> {
    try {
      const res = await this.authedFetch(accessToken, `/sell/account/v1/payment_policy`, {
        method: "POST",
        body: JSON.stringify({
          name,
          marketplaceId: this.config.marketplaceId ?? "EBAY_US",
          categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES" }],
          immediatePay: false,
        }),
      });
      const json = (await res.json()) as { paymentPolicyId: string };
      return json.paymentPolicyId;
    } catch (err) {
      const existing = duplicatePolicyIdOf(err);
      if (existing) return existing;
      throw err;
    }
  }

  async createReturnPolicy(accessToken: string, name: string): Promise<string> {
    try {
      const res = await this.authedFetch(accessToken, `/sell/account/v1/return_policy`, {
        method: "POST",
        body: JSON.stringify({
          name,
          marketplaceId: this.config.marketplaceId ?? "EBAY_US",
          categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES" }],
          returnsAccepted: true,
          returnPeriod: { value: 30, unit: "DAY" },
          refundMethod: "MONEY_BACK",
          returnShippingCostPayer: "BUYER",
        }),
      });
      const json = (await res.json()) as { returnPolicyId: string };
      return json.returnPolicyId;
    } catch (err) {
      const existing = duplicatePolicyIdOf(err);
      if (existing) return existing;
      throw err;
    }
  }

  private async findOfferId(accessToken: string, sku: string): Promise<string | null> {
    return (await this.findOffer(accessToken, sku))?.offerId ?? null;
  }

  private async findOffer(accessToken: string, sku: string): Promise<EbayOffer | null> {
    return (await this.findOffers(accessToken, sku))[0] ?? null;
  }

  private async findOffers(accessToken: string, sku: string): Promise<EbayOffer[]> {
    try {
      const res = await this.authedFetch(accessToken, `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`);
      return ((await res.json()) as Partial<EbayOffersResponse>).offers ?? [];
    } catch (err) {
      // Confirmed live: eBay's own getOffers call returns a bare 404 ("This Offer is not
      // available.", errorId 25713) for a SKU that has never had an offer created, not a
      // 200 with an empty offers array as its own docs imply. createListing treats that
      // as "no offer yet, go create one" -- without this, a brand-new SKU's
      // very first publish attempt crashed here before it ever reached the create-offer
      // step, every single time.
      if (err instanceof EbayApiError && err.status === 404) return [];
      throw err;
    }
  }
}

/** See getListingState for eBay's definitions. */
function offerState(o: EbayOffer): ChannelListingState {
  if (o.status === "UNPUBLISHED") return "ended_by_seller";
  const status = o.listing?.listingStatus;
  if (status === "ENDED") return "ended_by_seller";
  if (status === "EBAY_ENDED") return "ended_by_ebay";
  if (o.listing?.listingOnHold === true) return "on_hold";
  if (status === "ACTIVE" || status === "OUT_OF_STOCK") return "live";
  return "unknown";
}

/** An auction's price is a starting bid, and another currency is another eBay site's. */
function fixedPriceUsdCents(o: EbayOffer): number | null {
  const price = o.pricingSummary?.price;
  if (!price || price.currency !== "USD" || (o.format !== undefined && o.format !== "FIXED_PRICE")) return null;
  const cents = Math.round(Number(price.value) * 100);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

function isOnEbay(o: EbayOffer): boolean {
  const state = offerState(o);
  return state === "live" || state === "on_hold";
}

function mapEbayInventoryItem(item: EbayInventoryItem): ExternalProduct {
  return {
    externalId: item.sku,
    // An inventory item can be saved without product details or availability yet.
    title: item.product?.title ?? "",
    descriptionHtml: item.product?.description ?? "",
    priceJpy: 0, // eBay does not track JPY; price lives on the offer in USD, not on the item.
    quantity: item.availability?.shipToLocationAvailability?.quantity ?? 0,
    images: item.product?.imageUrls ?? [],
    updatedAt: new Date(),
  };
}

function toAspects(itemSpecifics: Record<string, string | null>): Record<string, string[]> {
  const aspects: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(itemSpecifics)) {
    if (value !== null) aspects[key] = [value];
  }
  return aspects;
}

/** The first `<tag>` element's content (decoded unless it holds other elements), or null when absent or empty. */
function xmlText(xml: string, tag: string, decode = true): string | null {
  const raw = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1];
  if (!raw) return null;
  if (!decode) return raw;
  const text = raw
    .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
  return text || null;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
