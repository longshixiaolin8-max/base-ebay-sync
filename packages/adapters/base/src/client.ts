import type {
  ChannelAdapter,
  CreateListingInput,
  ExternalProduct,
  ListRecentSalesOptions,
  ListProductsParams,
  ListProductsResult,
  OAuthTokenSet,
  SaleEvent,
  UpdateListingInput,
} from "@ai-ec/core";
import { failsForAll, fetchWithRetry, readableJson } from "@ai-ec/core";
import { BASE_API_DEFAULT_HOST, BASE_OAUTH_SCOPES, type BaseAdapterConfig } from "./config.js";

interface BaseTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope?: string;
}

/** One of GET /1/categories: parent_number is the parent's `number`, 0 at the top level. */
interface BaseCategory {
  category_id: number | string;
  name: string;
  number: number | string;
  parent_number: number | string;
}

/** GET /1/users/me response -- verified against BASE's own reference
 *  (gist.github.com/baseinc/9759577): shop_id is documented as "a unique string ID that
 *  identifies the user" ("ユーザーを識別するユニークなID。文字列型"). */
interface BaseUserResponse {
  user: { shop_id: string };
}

/**
 * BASE's real /1/items response has no "images" array and no "updated" field — verified
 * against a live production item. Photos come as up to 20 flat img1_origin..img20_origin
 * fields (absent/null for unused slots), and the modification time is "modified", a Unix
 * epoch in seconds.
 */
const BASE_IMAGE_SLOT_COUNT = 20;

interface BaseItem {
  /** A JSON number (docs.thebase.in/api/items). Kept as text everywhere here: see mapBaseItem. */
  item_id: number | string;
  title: string;
  detail: string;
  price: number;
  stock: number;
  modified: number;
  /** 商品コード (items/add identifier); absent or null when the shop set none. */
  identifier?: string | null;
  /** 表示フラグ。1:表示、0:非表示 (docs.thebase.in/api/items, checked 2026-12-28). */
  visible?: number | string;
  /** バリエーション (items/detail); the item's stock is their sum. */
  variations?: unknown[] | null;
  [imgSlot: `img${number}_origin`]: string | null | undefined;
}

interface BaseItemsResponse {
  items: BaseItem[];
  offset: number;
  limit: number;
}

/**
 * BASE's real GET /1/orders (list) response has NO order_items at all -- verified against
 * BASE's own gist-hosted reference (gist.github.com/baseinc/9760824). `ordered` is a Unix
 * timestamp in seconds, same convention as items' `modified` field above.
 */
interface BaseOrderSummary {
  unique_key: string;
  ordered: number;
  /** unshippable / ordered / cancelled / dispatched / unpaid / shipping (BASE reference). */
  dispatch_status?: string;
}
interface BaseOrdersResponse {
  orders: BaseOrderSummary[];
}

/**
 * GET /1/orders/detail/:unique_key is where order_items (with real per-item pricing)
 * actually lives -- verified against BASE's own reference
 * (gist.github.com/baseinc/9930892). `item_id`/`total` are JSON numbers there, not strings.
 */
interface BaseOrderDetailItem {
  item_id: number;
  amount: number;
  /** price * amount, in whole JPY (BASE has no minor currency unit). */
  total: number;
  /** ordered:未対応、cancelled:キャンセル、dispatched:対応済 (docs.thebase.in/api/orders/detail). */
  status?: string;
}
interface BaseOrderDetail {
  unique_key: string;
  ordered: number;
  order_items: BaseOrderDetailItem[];
  /** Buyer's own contact fields (not the order_receiver/shipping-destination block, which
   *  has no email) -- verified against BASE's real API reference (gist.github.com/baseinc/
   *  9930892). Used only to send this platform's own shipping-notice email, since BASE has
   *  no webhook/notification feature of its own and this platform never writes order status
   *  back to BASE. */
  mail_address?: string;
  first_name?: string;
  last_name?: string;
  /** unshippable / ordered / cancelled / dispatched / unpaid / shipping (BASE reference). */
  dispatch_status?: string;
  /** When it was sent, Unix seconds. */
  dispatched?: number | null;
}

/** A person and a street in an order: the buyer's own, or the receiver's (order_receiver). */
interface RawBaseAddress {
  first_name?: string | null;
  last_name?: string | null;
  zip_code?: string | null;
  prefecture?: string | null;
  address?: string | null;
  address2?: string | null;
  tel?: string | null;
  country_code?: string | null;
}
interface RawBaseOrderToShip extends RawBaseAddress {
  dispatch_status?: string;
  payment?: string;
  total?: number;
  remark?: string | null;
  delivery_date?: string | null;
  delivery_time_zone?: string | null;
  shipping_method?: string | null;
  shipping_lines?: Array<{ shipping_method?: string | null }> | null;
  order_receiver?: RawBaseAddress | null;
  order_items?: Array<{
    title?: string;
    variation?: string | null;
    amount?: number;
    status?: string;
    shipping_method?: string | null;
    options?: Array<{ option_name?: string; option_value?: string | null }> | null;
  }>;
}

/**
 * Where to send one BASE order and what the buyer asked for (see getOrderShipTo). The fields up
 * to `unpaid` are the same as for an eBay order, so one screen shows both.
 */
export interface BaseOrderShipTo {
  /** null when BASE gives no street. */
  address: {
    name: string | null;
    company: null;
    line1: string | null;
    line2: string | null;
    city: null;
    /** The prefecture. */
    stateOrProvince: string | null;
    postalCode: string | null;
    countryCode: string | null;
    phone: string | null;
  } | null;
  viaEbayPartner: false;
  referenceId: null;
  cancelled: boolean;
  cancelRequested: false;
  unpaid: boolean;
  base: {
    /** Already sent, or on its way, on BASE. */
    sent: boolean;
    /** BASE's "対応開始前": not to be handled yet. */
    notStarted: boolean;
    /** What to collect on delivery (cash on delivery only). */
    codTotalJpy: number | null;
    remark: string | null;
    /** yyyy-mm-dd */
    deliveryDate: string | null;
    /** Four digits, from and to: 1214 is 12:00 to 14:00, 0812 the morning. */
    deliveryTimeZone: string | null;
    shippingMethods: string[];
    /** Every line still to be sent, with the size and what the buyer wrote or chose. */
    items: Array<{ title: string; variation: string | null; quantity: number; options: Array<{ name: string; value: string }> }>;
  };
}

/** What BASE says became of one order: cancelled or sent (see getOrderCancelState). */
export interface BaseOrderCancelState {
  /** The whole order is cancelled. */
  cancelled: boolean;
  /** Items cancelled out of an order that is not cancelled as a whole. */
  cancelledItemIds: string[];
  /** The whole order was sent ("dispatched") or is on its way ("shipping"). */
  shipped: boolean;
  /** Items already sent, when the order as a whole may not be. */
  shippedItemIds: string[];
  shippedAt?: Date;
}
interface BaseOrderDetailResponse {
  order: BaseOrderDetail;
}

class BaseApiError extends Error {
  readonly body: string;
  constructor(
    readonly status: number,
    sent: string,
  ) {
    const body = readableJson(sent);
    super(`BASE API error ${status}: ${body}`);
    this.body = body;
    this.name = "BaseApiError";
  }
}

/**
 * ChannelAdapter implementation for BASE (https://thebase.in).
 *
 * Endpoint paths follow BASE's public REST API (api.thebase.in/1/*, OAuth2 authorization
 * code flow). Field names should be re-verified against the current BASE API reference
 * before production use — this client centralizes all of BASE's HTTP shape behind the
 * ChannelAdapter interface, so any wording drift only needs a fix in this one file.
 */
export class BaseAdapter implements ChannelAdapter {
  readonly channel = "base" as const;
  private readonly apiBaseUrl: string;

  constructor(private readonly config: BaseAdapterConfig) {
    this.apiBaseUrl = config.apiBaseUrl ?? BASE_API_DEFAULT_HOST;
  }

  getAuthorizationUrl(state: string, redirectUri: string): string {
    const url = new URL(`${this.apiBaseUrl}/1/oauth/authorize`);
    // Verified against BASE's official reference (docs.thebase.in/api/oauth/authorize):
    // response_type=code and redirect_uri (the OAuth-standard name) are both required.
    // scope must be space-separated using BASE's real scope names (see config.ts).
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", BASE_OAUTH_SCOPES.join(" "));
    url.searchParams.set("state", state);
    return url.toString();
  }

  async exchangeCodeForToken(code: string, redirectUri: string): Promise<OAuthTokenSet> {
    return this.requestToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    });
  }

  async refreshToken(refreshToken: string): Promise<OAuthTokenSet> {
    return this.requestToken({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
  }

  /**
   * The tenant-isolation fix that replaced oauth-base's "default" externalAccountId
   * fallback: BASE has no shop id in the OAuth token response itself, but GET /1/users/me
   * (authenticated with this connection's own access token) returns it as shop_id, which
   * BASE's own reference documents as a unique per-user string id -- exactly what
   * oauth_connections needs as a stable primary key instead of every BASE connection
   * colliding on the literal string "default".
   */
  async getAuthenticatedShopId(accessToken: string): Promise<string> {
    const res = await this.authedFetch(accessToken, "/1/users/me");
    const json = (await res.json()) as BaseUserResponse;
    if (!json.user?.shop_id) {
      throw new BaseApiError(res.status, "BASE /1/users/me response had no user.shop_id field");
    }
    return json.user.shop_id;
  }

  private async requestToken(extra: Record<string, string>): Promise<OAuthTokenSet> {
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      ...extra,
    });
    const res = await fetchWithRetry(`${this.apiBaseUrl}/1/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new BaseApiError(res.status, await res.text());
    const json = (await res.json()) as BaseTokenResponse;
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: new Date(Date.now() + json.expires_in * 1000),
      scope: json.scope ?? null,
    };
  }

  private async authedFetch(accessToken: string, path: string, init?: RequestInit): Promise<Response> {
    const res = await fetchWithRetry(`${this.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...init?.headers,
      },
    });
    if (!res.ok) throw new BaseApiError(res.status, await res.text());
    return res;
  }

  /**
   * Every BASE write. BASE reads POST parameters only as application/x-www-form-urlencoded
   * (docs.thebase.in/api/ 「リクエスト」, checked 2026-12-20): a JSON body is not read at all and
   * BASE answers 400 "item_idは自然数で指定してください。" (seen in production on the first edit).
   */
  private async authedPost(accessToken: string, path: string, params: Record<string, string | number>): Promise<Response> {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) body.append(key, String(value));
    return this.authedFetch(accessToken, path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  }

  async listProducts(accessToken: string, params: ListProductsParams): Promise<ListProductsResult> {
    const limit = 100;
    const offset = params.cursor ? Number(params.cursor) : 0;
    const search = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    const res = await this.authedFetch(accessToken, `/1/items?${search.toString()}`);
    const json = (await res.json()) as BaseItemsResponse;
    const items = json.items
      .filter((item) => !params.since || new Date(item.modified * 1000) >= params.since)
      .map(mapBaseItem);
    return {
      items,
      nextCursor: json.items.length === limit ? String(offset + limit) : undefined,
    };
  }

  async getProduct(accessToken: string, externalId: string): Promise<ExternalProduct | null> {
    // item_id is a path segment here, not a query param -- verified against BASE's own
    // reference (docs.thebase.in/docs/api/items/detail): GET /1/items/detail/:item_id.
    const item = await this.itemDetail(accessToken, externalId);
    return item ? mapBaseItem(item) : null;
  }

  /** Null for an item the shop does not have (deleted): BASE answers 400 "no_item" (docs.thebase.in/api/items/detail). */
  private async itemDetail(accessToken: string, itemId: string): Promise<BaseItem | null> {
    try {
      const res = await this.authedFetch(accessToken, `/1/items/detail/${itemId}`);
      return ((await res.json()) as { item: BaseItem | null }).item ?? null;
    } catch (err) {
      if (err instanceof BaseApiError && err.status === 400 && /"error"\s*:\s*"no_item"/.test(err.body)) return null;
      throw err;
    }
  }

  /**
   * BASE is the source of truth for its own listings: the generic channel createListing is not
   * how an item gets there. An item the seller lists from this app goes through addItem (V2
   * 直接出品), only on the seller's own request; nothing creates or deletes one automatically.
   */
  async createListing(_accessToken: string, _input: CreateListingInput): Promise<{ externalId: string }> {
    throw new Error(
      "createListing is not supported for the BASE channel: products originate in BASE, not from this platform",
    );
  }

  async updateListing(accessToken: string, externalId: string, input: UpdateListingInput): Promise<void> {
    const payload: Record<string, string | number> = {};
    if (input.titleEn !== undefined) payload.title = input.titleEn;
    if (input.priceUsd !== undefined) payload.price = input.priceUsd;
    await this.authedPost(accessToken, `/1/items/edit`, { item_id: externalId, ...payload });
  }

  /**
   * V2 一元管理: writes a merchant's edit made in this service back to their BASE item. Only
   * the fields given are sent. The names are the ones BASE's item detail returns (title,
   * detail, price -- see mapBaseItem). Throws BaseApiError when BASE refuses (status only in
   * the message the caller shows).
   */
  async editItem(
    accessToken: string,
    externalId: string,
    fields: { title?: string; detail?: string; price?: number; visible?: 0 | 1; stock?: number },
  ): Promise<void> {
    const payload: Record<string, string | number> = {};
    if (fields.stock !== undefined) payload.stock = fields.stock;
    if (fields.title !== undefined) payload.title = fields.title;
    if (fields.detail !== undefined) payload.detail = fields.detail;
    if (fields.price !== undefined) payload.price = fields.price;
    if (fields.visible !== undefined) payload.visible = fields.visible;
    if (Object.keys(payload).length === 0) return;
    await this.authedPost(accessToken, `/1/items/edit`, { item_id: externalId, ...payload });
  }

  /**
   * V2 直接出品: creates an item in the shop (POST /1/items/add, docs.thebase.in checked
   * 2026-12-19: title, price and stock required; at most 1,000 new items a shop a day).
   * Sent once, never retried here: when the answer is lost, look the item up by its
   * `identifier` (findItemIdByIdentifier) before adding again.
   */
  async addItem(
    accessToken: string,
    fields: { title: string; detail: string; price: number; stock: number; identifier: string; visible: 0 | 1 },
  ): Promise<string> {
    const res = await this.authedPost(accessToken, `/1/items/add`, fields);
    const json = (await res.json()) as { item?: { item_id?: number | string } };
    const id = json.item?.item_id;
    if (id === undefined || id === null) throw new BaseApiError(res.status, "BASE /1/items/add response had no item.item_id");
    return String(id);
  }

  /**
   * Gives BASE one photo by URL (POST /1/items/add_image: image_no 1-20, jpg/png/gif up to
   * 4 MB). BASE fetches the URL and keeps its own copy; the URL may expire afterwards.
   */
  async addImage(accessToken: string, itemId: string, imageNo: number, imageUrl: string): Promise<void> {
    await this.authedPost(accessToken, `/1/items/add_image`, { item_id: itemId, image_no: imageNo, image_url: imageUrl });
  }

  /**
   * The item with its photos by number: slot i (0-based) is BASE's image_no i + 1, null when
   * empty. `images` on the product drops the empty slots; changing photos needs the numbers.
   */
  async getItemWithImageSlots(accessToken: string, itemId: string): Promise<{ item: ExternalProduct; slots: Array<string | null> } | null> {
    const item = await this.itemDetail(accessToken, itemId);
    return item ? { item: mapBaseItem(item), slots: imageSlotsOf(item) } : null;
  }

  /**
   * Gives BASE one photo by URL into one number, and returns the item as BASE answers with it
   * (POST /1/items/add_image). The same call as addImage, keeping BASE's answer.
   */
  async addImageToSlot(accessToken: string, itemId: string, imageNo: number, imageUrl: string): Promise<{ item: ExternalProduct; slots: Array<string | null> }> {
    const res = await this.authedPost(accessToken, `/1/items/add_image`, { item_id: itemId, image_no: imageNo, image_url: imageUrl });
    return itemAnswer(res, "add_image");
  }

  /**
   * Removes the photo with one number (POST /1/items/delete_image: item_id, image_no 1-20,
   * docs.thebase.in, checked 2026-12-19). The photos after it keep their numbers: BASE does not
   * move them up. Returns the item as BASE answers.
   */
  async deleteImage(accessToken: string, itemId: string, imageNo: number): Promise<{ item: ExternalProduct; slots: Array<string | null> }> {
    const res = await this.authedPost(accessToken, `/1/items/delete_image`, { item_id: itemId, image_no: imageNo });
    return itemAnswer(res, "delete_image");
  }

  /** The newest items' ids by 商品コード: recovers an items/add whose answer was lost. */
  async findItemIdByIdentifier(accessToken: string, identifier: string): Promise<string | null> {
    const search = new URLSearchParams({ order: "created", sort: "desc", limit: "100" });
    const res = await this.authedFetch(accessToken, `/1/items?${search.toString()}`);
    const json = (await res.json()) as BaseItemsResponse;
    const found = json.items.find((item) => item.identifier === identifier);
    return found ? String(found.item_id) : null;
  }

  async delistProduct(accessToken: string, externalId: string): Promise<void> {
    await this.authedPost(accessToken, `/1/items/edit`, { item_id: externalId, visible: 0 });
  }

  /**
   * The names of the shop's own categories one item is in (docs.thebase.in/api/item_categories/detail
   * and /api/categories, scope read_items, checked 2026-12-26). `own`: the most specific ones
   * the item is in. `above`: every category those sit under (up to three levels).
   */
  async getItemCategories(accessToken: string, itemId: string): Promise<{ own: string[]; above: string[] }> {
    const res = await this.authedFetch(accessToken, `/1/item_categories/detail/${itemId}`);
    const ids = new Set((((await res.json()) as { item_categories?: Array<{ category_id: number | string }> }).item_categories ?? []).map((c) => String(c.category_id)));
    if (ids.size === 0) return { own: [], above: [] };
    const list = await this.authedFetch(accessToken, "/1/categories");
    const all = ((await list.json()) as { categories?: BaseCategory[] }).categories ?? [];
    const byNumber = new Map(all.map((c) => [String(c.number), c]));
    const above = new Set<BaseCategory>();
    const mine = all.filter((c) => ids.has(String(c.category_id)));
    for (const c of mine) {
      let parent = byNumber.get(String(c.parent_number));
      for (; parent && parent !== c && !above.has(parent); parent = byNumber.get(String(parent.parent_number))) above.add(parent);
    }
    return { own: mine.filter((c) => !above.has(c)).map((c) => c.name), above: [...above].map((c) => c.name) };
  }

  async setInventory(accessToken: string, externalId: string, quantity: number): Promise<void> {
    await this.authedPost(accessToken, `/1/items/edit`, { item_id: externalId, stock: quantity });
  }

  async getInventory(accessToken: string, externalId: string): Promise<number | null> {
    const product = await this.getProduct(accessToken, externalId);
    return product?.quantity ?? null;
  }

  /** Whether this order, or some of its items, was cancelled or sent (GET /1/orders/detail/:unique_key). */
  async getOrderCancelState(accessToken: string, uniqueKey: string): Promise<BaseOrderCancelState> {
    const res = await this.authedFetch(accessToken, `/1/orders/detail/${encodeURIComponent(uniqueKey)}`);
    const { order } = (await res.json()) as BaseOrderDetailResponse;
    const cancelled = order.dispatch_status === "cancelled";
    // The same item can be on several lines (engraved differently, or in two sizes) and is one
    // order here: it is cancelled, or sent, only once all of its lines are.
    const items = [...new Set(order.order_items.map((i) => String(i.item_id)))];
    const linesOf = (id: string) => order.order_items.filter((i) => String(i.item_id) === id);
    const cancelledItemIds = cancelled ? [] : items.filter((id) => linesOf(id).every((i) => i.status === "cancelled"));
    const shipped = order.dispatch_status === "dispatched" || order.dispatch_status === "shipping";
    const shippedItemIds = cancelled ? [] : items.filter((id) => !cancelledItemIds.includes(id) && linesOf(id).every((i) => i.status === "dispatched" || i.status === "cancelled"));
    return { cancelled, cancelledItemIds, shipped, shippedItemIds, ...(order.dispatched ? { shippedAt: new Date(order.dispatched * 1000) } : {}) };
  }

  /**
   * The delivery address and the buyer's wishes for one order, read when the seller asks. It is
   * the buyer's personal data: callers show it and do not store or log it.
   */
  async getOrderShipTo(accessToken: string, uniqueKey: string): Promise<BaseOrderShipTo> {
    const res = await this.authedFetch(accessToken, `/1/orders/detail/${encodeURIComponent(uniqueKey)}`);
    const { order } = (await res.json()) as { order: RawBaseOrderToShip };
    const text = (v: string | null | undefined) => v?.trim() || null;
    // The buyer's own address only when no receiver was given at all: half a receiver must not
    // send the parcel to the buyer's home instead.
    const receiver = order.order_receiver;
    const a: RawBaseAddress = receiver && Object.values(receiver).some((v) => text(v)) ? receiver : order;
    const items = (order.order_items ?? []).filter((i) => i.status !== "cancelled" && i.status !== "dispatched");
    const methods = [order.shipping_method, ...(order.shipping_lines ?? []).map((l) => l.shipping_method), ...items.map((i) => i.shipping_method)].map(text);
    return {
      address: text(a.address)
        ? {
            name: [text(a.last_name), text(a.first_name)].filter(Boolean).join(" ") || null,
            company: null,
            line1: text(a.address),
            line2: text(a.address2),
            city: null,
            stateOrProvince: text(a.prefecture),
            postalCode: text(a.zip_code),
            countryCode: text(a.country_code),
            phone: text(a.tel),
          }
        : null,
      viaEbayPartner: false,
      referenceId: null,
      cancelled: order.dispatch_status === "cancelled",
      cancelRequested: false,
      unpaid: order.dispatch_status === "unpaid",
      base: {
        sent: order.dispatch_status === "dispatched" || order.dispatch_status === "shipping",
        notStarted: order.dispatch_status === "unshippable",
        codTotalJpy: order.payment === "cod" && typeof order.total === "number" ? order.total : null,
        remark: text(order.remark),
        deliveryDate: text(order.delivery_date),
        deliveryTimeZone: text(order.delivery_time_zone),
        shippingMethods: [...new Set(methods.filter((m): m is string => m !== null))],
        items: items.map((i) => ({
          title: i.title ?? "",
          variation: text(i.variation),
          quantity: i.amount ?? 1,
          options: (i.options ?? []).flatMap((o) => (text(o.option_value) ? [{ name: o.option_name ?? "", value: text(o.option_value)! }] : [])),
        })),
      },
    };
  }

  async listRecentSales(accessToken: string, since: Date, options: ListRecentSalesOptions = {}): Promise<SaleEvent[]> {
    // BASE's own reference wants "yyyy-mm-dd hh:mm:ss", not full ISO 8601 -- but its
    // timezone is undocumented anywhere found, so this is only a best-effort server-side
    // prefilter (assuming JST, a Japan-only API); the client-side filter below against each
    // order's own unambiguous Unix `ordered` timestamp is what actually guarantees
    // correctness regardless of whether that assumption holds -- the same defense-in-depth
    // pattern listProducts already uses for `modified` above.
    const sales: SaleEvent[] = [];
    const seen = new Set<string>();
    const { unread } = options;
    const passOver = new Set(unread?.known);
    let failedInARow = 0;
    /** Returns false when nothing more is to be read. */
    const readOne = async (key: string): Promise<boolean> => {
      try {
        sales.push(...(await this.salesOfOrder(accessToken, key)));
        failedInARow = 0;
        if (passOver.has(key)) unread?.onRead(key);
        return true;
      } catch (err) {
        if (!unread) throw err;
        if (failsForAll(err)) {
          unread.onStopped(err as Error);
          return false;
        }
        unread.onFailed(key);
        if (passOver.has(key) || ++failedInARow < FAILED_IN_A_ROW) return true;
        unread.onStopped(err as Error);
        return false;
      }
    };
    for (let page = 0; page < MAX_ORDER_PAGES; page++) {
      if (page > 0 && options.canFetchMore && !options.canFetchMore()) break;
      const search = new URLSearchParams({
        start_ordered: formatBaseDateTimeJst(since),
        limit: String(ORDERS_PER_PAGE),
        offset: String(page * ORDERS_PER_PAGE),
      });
      const res = await this.authedFetch(accessToken, `/1/orders?${search.toString()}`);
      const { orders } = (await res.json()) as BaseOrdersResponse;
      const inPeriod = orders.filter((order) => new Date(order.ordered * 1000) >= since);
      // An order cancelled before it was ever seen here takes no stock and needs no shipping.
      // One that arrives between two pages moves the rest down: skip what page 1 already gave.
      const recentOrders = inPeriod.filter((order) => order.dispatch_status !== "cancelled" && !seen.has(order.unique_key));
      for (const order of recentOrders) seen.add(order.unique_key);

      // The list response has no order_items (see BaseOrderSummary above) -- same
      // "list is thin, detail has the real data" shape already established for items
      // (getProduct), so each order needs its own detail call.
      // The poll looks back several minutes on every run, so most listed orders were already
      // handled by an earlier run: skip their detail calls (one fetch each).
      const known = options.knownOrderIds && recentOrders.length > 0
        ? await options.knownOrderIds(recentOrders.map((o) => o.unique_key))
        : new Set<string>();
      for (const orderSummary of recentOrders) {
        if (known.has(orderSummary.unique_key) || passOver.has(orderSummary.unique_key)) continue;
        if (options.canFetchMore && !options.canFetchMore()) return sales;
        if (!(await readOne(orderSummary.unique_key))) return sales;
      }
      // A short page is the last one; one that reaches past the period has nothing after it.
      if (orders.length < ORDERS_PER_PAGE || inPeriod.length < orders.length) break;
    }
    for (const key of unread?.again ?? []) {
      if (options.canFetchMore && !options.canFetchMore()) break;
      if (!(await readOne(key))) break;
    }
    return sales;
  }

  private async salesOfOrder(accessToken: string, uniqueKey: string): Promise<SaleEvent[]> {
    const res = await this.authedFetch(accessToken, `/1/orders/detail/${encodeURIComponent(uniqueKey)}`);
    const { order } = (await res.json()) as BaseOrderDetailResponse;
    if (order.dispatch_status === "cancelled") return [];
    const buyerName = [order.last_name, order.first_name].filter(Boolean).join(" ") || undefined;
    return order.order_items
      .filter((item) => item.status !== "cancelled")
      .map((item) => ({
        channel: "base",
        externalProductId: String(item.item_id),
        externalOrderId: order.unique_key,
        quantitySold: item.amount,
        occurredAt: new Date(order.ordered * 1000),
        salePriceJpy: item.total,
        buyerEmail: order.mail_address || undefined,
        buyerName,
      }));
  }
}

/** BASE's documented maximum for GET /1/orders (its default is only 20). */
const ORDERS_PER_PAGE = 100;
/** This many orders in a row that cannot be read: BASE itself may be down. */
const FAILED_IN_A_ROW = 3;
/** Safety stop: 5,000 orders in one poll. */
const MAX_ORDER_PAGES = 50;

function formatBaseDateTimeJst(date: Date): string {
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${jst.getUTCFullYear()}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}:${pad(jst.getUTCSeconds())}`;
}

function imageSlotsOf(item: BaseItem): Array<string | null> {
  const slots: Array<string | null> = [];
  for (let i = 1; i <= BASE_IMAGE_SLOT_COUNT; i++) slots.push(item[`img${i}_origin`] || null);
  return slots;
}

async function itemAnswer(res: Response, call: string): Promise<{ item: ExternalProduct; slots: Array<string | null> }> {
  const json = (await res.json()) as { item?: BaseItem | null };
  if (!json.item) throw new BaseApiError(res.status, `BASE /1/items/${call} response had no item`);
  return { item: mapBaseItem(json.item), slots: imageSlotsOf(json.item) };
}

function extractImages(item: BaseItem): string[] {
  const images: string[] = [];
  for (let i = 1; i <= BASE_IMAGE_SLOT_COUNT; i++) {
    const url = item[`img${i}_origin`];
    if (url) images.push(url);
  }
  return images;
}

/** Without U+0000, which means nothing in a text and no Postgres text can hold. A missing one stays missing (null), to be refused as such. */
function keepable(text: string): string {
  return typeof text === "string" ? text.replaceAll("\0", "") : text;
}

function mapBaseItem(item: BaseItem): ExternalProduct {
  return {
    // Compared with the text in our records: as a number it never matched any of them.
    externalId: String(item.item_id),
    title: keepable(item.title),
    descriptionHtml: keepable(item.detail),
    priceJpy: item.price,
    quantity: item.stock,
    images: extractImages(item),
    updatedAt: new Date(item.modified * 1000),
    ...(item.identifier ? { identifier: item.identifier } : {}),
    ...(Array.isArray(item.variations) && item.variations.length > 0 ? { hasVariations: true } : {}),
    ...(item.visible !== undefined && Number(item.visible) === 0 ? { hidden: true } : {}),
  };
}
