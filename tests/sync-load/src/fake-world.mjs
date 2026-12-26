/**
 * Fake BASE and eBay APIs behind globalThis.fetch, with the limits that matter:
 * - Workers Free: 50 external fetches per invocation. The 51st throws, as Workers does
 *   ("Too many subrequests").
 * - BASE: 5,000 calls per shop and hour, 100,000 per day; past that the API answers 400
 *   with hour_api_limit / day_api_limit (docs.thebase.in/api).
 * Every call is counted per invocation, per host and per BASE shop.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export const invocation = new AsyncLocalStorage();
export const SUBREQUEST_LIMIT = 50;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Catalog of one shop: products 0..n-1. Half have 8 images (detail needed), half 3. */
export function makeShop(shopId, n, baseModifiedSec) {
  const items = new Map();
  for (let i = 0; i < n; i++) {
    const id = `${shopId.replace(/\D/g, "")}${String(i).padStart(5, "0")}`;
    items.set(id, {
      item_id: id,
      title: `テスト商品 ${shopId} ${i}`,
      detail: `<p>説明 ${i}</p>`,
      price: 1000 + (i % 50) * 100,
      stock: 10,
      modified: baseModifiedSec,
      images: Array.from({ length: i % 2 === 0 ? 8 : 3 }, (_, k) => `https://img.example/${id}/${k}.jpg`),
    });
  }
  return { shopId, items, orders: [] };
}

function itemJson(item, slots) {
  const out = { item_id: item.item_id, title: item.title, detail: item.detail, price: item.price, stock: item.stock, modified: item.modified };
  item.images.slice(0, slots).forEach((url, k) => (out[`img${k + 1}_origin`] = url));
  return out;
}

export class FakeWorld {
  constructor(now) {
    this.now = now; // () => ms
    this.shops = new Map(); // shopId -> shop
    this.ebay = new Map(); // sku -> quantity
    this.ebayOrders = new Map(); // shopId -> orders of that seller
    this.metrics = this.freshMetrics();
    this.baseHour = new Map(); // shopId|hour -> calls
    this.baseDay = new Map();
  }

  freshMetrics() {
    return { fetches: 0, byKind: {}, overLimit: 0, baseQuotaErrors: 0, perShopHourMax: 0 };
  }

  count(kind) {
    this.metrics.byKind[kind] = (this.metrics.byKind[kind] ?? 0) + 1;
  }

  shopOf(req) {
    const auth = req.headers.get("authorization") ?? "";
    const m = /Bearer base:([^:]+):/.exec(auth);
    return m ? this.shops.get(m[1]) : undefined;
  }

  async fetch(input, init) {
    const req = input instanceof Request ? input : new Request(input, init);
    const scope = invocation.getStore();
    if (scope) {
      scope.fetches += 1;
      if (scope.fetches > SUBREQUEST_LIMIT) {
        this.metrics.overLimit += 1;
        throw new Error("Too many subrequests.");
      }
    }
    this.metrics.fetches += 1;
    const url = new URL(req.url);
    if (url.hostname === "api.thebase.in") return this.base(req, url);
    if (url.hostname === "api.ebay.com") return this.ebayApi(req, url);
    if (url.hostname === "api.frankfurter.app") {
      // V15 FX refresh (ECB reference rate), at most once per 6 hours across all tenants.
      this.count("fx");
      return json({ base: "JPY", date: new Date(this.now()).toISOString().slice(0, 10), rates: { USD: 0.0066 } });
    }
    this.count(`other:${url.hostname}`);
    return json({}, 404);
  }

  async base(req, url) {
    const path = url.pathname;
    if (path === "/1/oauth/token") {
      this.count("base:token");
      const body = new URLSearchParams(await req.text());
      const shopId = (body.get("refresh_token") ?? "").replace(/^refresh:/, "");
      return json({ access_token: `base:${shopId}:${this.now()}`, refresh_token: `refresh:${shopId}`, expires_in: 3600 });
    }
    const shop = this.shopOf(req);
    if (!shop) return json({ error: "invalid_token" }, 401);
    // Per-shop quota windows.
    const hour = Math.floor(this.now() / 3_600_000);
    const day = Math.floor((this.now() + 9 * 3_600_000) / 86_400_000);
    const hk = `${shop.shopId}|${hour}`;
    const dk = `${shop.shopId}|${day}`;
    const h = (this.baseHour.get(hk) ?? 0) + 1;
    const d = (this.baseDay.get(dk) ?? 0) + 1;
    this.baseHour.set(hk, h);
    this.baseDay.set(dk, d);
    this.metrics.perShopHourMax = Math.max(this.metrics.perShopHourMax, h);
    if (h > 5_000 || d > 100_000) {
      this.metrics.baseQuotaErrors += 1;
      return json({ error: h > 5_000 ? "hour_api_limit" : "day_api_limit" }, 400);
    }
    if (path === "/1/items") {
      this.count("base:items");
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const items = [...shop.items.values()].slice(offset, offset + limit).map((i) => itemJson(i, 5));
      return json({ items, offset, limit });
    }
    let m = /^\/1\/items\/detail\/(.+)$/.exec(path);
    if (m) {
      this.count("base:item_detail");
      const item = shop.items.get(m[1]);
      return item ? json({ item: itemJson(item, 20) }) : json({ error: "not_found" }, 404);
    }
    if (path === "/1/items/edit") {
      this.count("base:item_edit");
      // Like the real BASE (docs.thebase.in/api/ 「リクエスト」): POST parameters are read only as
      // application/x-www-form-urlencoded; any other body is not read, so item_id is missing.
      const raw = await req.text();
      const isForm = (req.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded");
      const body = isForm ? Object.fromEntries(new URLSearchParams(raw)) : {};
      if (!/^\d+$/.test(String(body.item_id ?? ""))) {
        this.count("base:item_edit_rejected");
        return json({ error: "validation_error", error_description: "item_idは自然数で指定してください。" }, 400);
      }
      const item = shop.items.get(String(body.item_id));
      if (item && body.stock !== undefined) {
        item.stock = Number(body.stock);
        item.modified = Math.floor(this.now() / 1000);
      }
      return json({ item: item ? itemJson(item, 20) : null });
    }
    if (path === "/1/orders") {
      this.count("base:orders");
      return json({ orders: shop.orders.map((o) => ({ unique_key: o.unique_key, ordered: o.ordered })) });
    }
    m = /^\/1\/orders\/detail\/(.+)$/.exec(path);
    if (m) {
      this.count("base:order_detail");
      const o = shop.orders.find((x) => x.unique_key === m[1]);
      return json({ order: { unique_key: o.unique_key, ordered: o.ordered, order_items: [{ item_id: Number(o.item_id), amount: 1, total: 1000 }] } });
    }
    this.count(`base:other:${path}`);
    return json({ error: "unknown" }, 404);
  }

  async ebayApi(req, url) {
    const path = url.pathname;
    if (path === "/identity/v1/oauth2/token") {
      this.count("ebay:token");
      const body = new URLSearchParams(await req.text());
      const shopId = (body.get("refresh_token") ?? "").replace(/^ebay-refresh:/, "");
      return json({ access_token: `ebay:${shopId}:${this.now()}`, refresh_token: `ebay-refresh:${shopId}`, expires_in: 7200, refresh_token_expires_in: 47304000 });
    }
    if (path === "/sell/fulfillment/v1/order") {
      this.count("ebay:orders");
      // Each seller sees only its own orders (the token names the seller).
      const shopId = /Bearer ebay:([^:]+):/.exec(req.headers.get("authorization") ?? "")?.[1];
      const orders = this.ebayOrders.get(shopId) ?? [];
      return json({ orders, total: orders.length, limit: 200, offset: 0 });
    }
    const m = /^\/sell\/inventory\/v1\/inventory_item\/(.+)$/.exec(path);
    if (m) {
      const sku = decodeURIComponent(m[1]);
      if (req.method === "GET") {
        this.count("ebay:inventory_get");
        return json({
          sku,
          availability: { shipToLocationAvailability: { quantity: this.ebay.get(sku) ?? 10 } },
          condition: "NEW",
          product: { title: "Item", description: "<p>Item</p>", imageUrls: ["https://img.example/x.jpg"], aspects: { Brand: ["Unbranded"] } },
        });
      }
      this.count("ebay:inventory_put");
      const body = JSON.parse(await req.text());
      this.ebay.set(sku, body.availability?.shipToLocationAvailability?.quantity ?? 0);
      return new Response(null, { status: 204 });
    }
    if (path === "/sell/inventory/v1/offer") {
      this.count("ebay:offers_get");
      const sku = url.searchParams.get("sku");
      return json({ offers: [{ offerId: `offer-${sku}`, sku, status: "PUBLISHED", format: "FIXED_PRICE", listing: { listingId: `l-${sku}`, listingStatus: "ACTIVE" } }] });
    }
    if (path === "/sell/inventory/v1/bulk_update_price_quantity") {
      this.count("ebay:bulk_quantity");
      const { requests } = JSON.parse(await req.text());
      for (const r of requests) this.ebay.set(r.sku, r.shipToLocationAvailability.quantity);
      return json({ responses: requests.map((r) => ({ sku: r.sku, statusCode: 200 })) });
    }
    this.count(`ebay:other:${path}`);
    return json({}, 404);
  }
}
