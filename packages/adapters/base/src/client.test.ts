import { beforeEach, describe, expect, it, vi } from "vitest";
import { BaseAdapter } from "./client.js";

const config = { clientId: "cid", clientSecret: "secret", apiBaseUrl: "https://api.example-base.test" };

/** A BASE write's parameters, as BASE reads them (application/x-www-form-urlencoded). */
function form(init: { body: URLSearchParams | string }): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(init.body.toString()));
}

function mockFetchOnce(body: unknown, status = 200) {
  return vi.fn().mockResolvedValueOnce({
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

/** For calls that make more than one sequential fetch (e.g. listRecentSales' list-then-detail
 *  calls) -- each body is returned to the next fetch() call in order. */
function mockFetchSequence(bodies: unknown[]) {
  const fn = vi.fn();
  for (const body of bodies) {
    fn.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  }
  return fn;
}

describe("BaseAdapter", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds the authorization URL with required scopes", () => {
    const adapter = new BaseAdapter(config);
    const url = new URL(adapter.getAuthorizationUrl("state123", "https://app.example/callback"));
    expect(url.origin + url.pathname).toBe("https://api.example-base.test/1/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("state")).toBe("state123");
    expect(url.searchParams.get("scope")).toBe("read_items write_items read_orders read_users");
  });

  it("exchanges an authorization code for tokens", async () => {
    const fetchMock = mockFetchOnce({
      access_token: "at",
      refresh_token: "rt",
      expires_in: 3600,
      scope: "read_items",
    });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const tokens = await adapter.exchangeCodeForToken("code123", "https://app.example/callback");

    expect(tokens.accessToken).toBe("at");
    expect(tokens.refreshToken).toBe("rt");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-base.test/1/oauth/token",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("maps BASE items to ExternalProduct, reading photos from imgN_origin fields", async () => {
    // Shape verified against a live BASE item: no "images" array, no "updated" field —
    // photos are flat img1_origin.. fields and the timestamp is "modified" (Unix seconds).
    const fetchMock = mockFetchOnce({
      items: [
        {
          item_id: "item-1",
          title: "T-Shirt",
          detail: "<p>desc</p>",
          price: 3000,
          stock: 5,
          modified: 1788157953,
          img1_origin: "https://img.example/1.jpg",
          img2_origin: "https://img.example/2.jpg",
          img3_origin: null,
        },
      ],
      offset: 0,
      limit: 100,
    });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const result = await adapter.listProducts("token", {});

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      externalId: "item-1",
      title: "T-Shirt",
      priceJpy: 3000,
      quantity: 5,
      images: ["https://img.example/1.jpg", "https://img.example/2.jpg"],
    });
    expect(result.items[0]?.updatedAt).toEqual(new Date(1788157953 * 1000));
    expect(result.nextCursor).toBeUndefined();
  });

  it("maps BASE items with no img*_origin fields to an empty images array", async () => {
    const fetchMock = mockFetchOnce({
      items: [
        {
          item_id: "item-2",
          title: "No Photo Yet",
          detail: "<p>desc</p>",
          price: 1500,
          stock: 1,
          modified: 1788157953,
        },
      ],
      offset: 0,
      limit: 100,
    });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const result = await adapter.listProducts("token", {});

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.images).toEqual([]);
  });

  it("gives the item number as text, the way it is kept: BASE answers a number", async () => {
    const item = { item_id: 1234, title: "T", detail: "", price: 1, stock: 1, modified: 1 };
    const adapter = new BaseAdapter(config);
    vi.stubGlobal("fetch", mockFetchOnce({ items: [item] }));
    expect((await adapter.listProducts("token", {})).items[0]!.externalId).toBe("1234");
    vi.stubGlobal("fetch", mockFetchOnce({ item }));
    expect((await adapter.getProduct("token", "1234"))!.externalId).toBe("1234");
  });

  it("marks an item with variations (its stock is set per variation)", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetchOnce({
        item: { item_id: "v1", title: "T", detail: "", price: 1, stock: 3, modified: 1, variations: [{ variation_id: 11, variation_stock: 3 }] },
      }),
    );
    expect((await new BaseAdapter(config).getProduct("token", "v1"))?.hasVariations).toBe(true);
    vi.stubGlobal("fetch", mockFetchOnce({ item: { item_id: "v2", title: "T", detail: "", price: 1, stock: 3, modified: 1, variations: [] } }));
    expect((await new BaseAdapter(config).getProduct("token", "v2"))?.hasVariations).toBeUndefined();
  });

  it("marks an item hidden from the shop, and only that", async () => {
    const item = (over: object) => ({ item_id: "1", title: "T", detail: "", price: 1, stock: 3, modified: 1, ...over });
    vi.stubGlobal("fetch", mockFetchOnce({ items: [item({ visible: 0 }), item({ visible: "0" }), item({ visible: 1 }), item({})], offset: 0, limit: 100 }));
    expect((await new BaseAdapter(config).listProducts("token", {})).items.map((i) => i.hidden)).toEqual([true, true, undefined, undefined]);
  });

  it("says a deleted item is not there, and never takes another refusal for that", async () => {
    const answer = (status: number, body: object) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
    answer(400, { error: "no_item", error_description: "商品が見つかりませんでした。" });
    expect(await new BaseAdapter(config).getProduct("token", "9")).toBeNull();
    expect(await new BaseAdapter(config).getItemWithImageSlots("token", "9")).toBeNull();
    for (const error of ["no_item_id", "invalid_request", "hour_api_limit"]) {
      answer(400, { error, error_description: "no_item ではありません" });
      await expect(new BaseAdapter(config).getProduct("token", "9"), error).rejects.toThrow("BASE API error 400");
    }
  });

  it("getProduct fetches the detail endpoint with item_id as a path segment, not a query param", async () => {
    // BASE's own reference (docs.thebase.in/docs/api/items/detail): GET /1/items/detail/:item_id.
    // items/detail also carries the full up-to-20 image slots, unlike items/search which is
    // capped at 5 -- verified live via a real product that has 6 photos on BASE but only 5
    // came through listProducts.
    const fetchMock = mockFetchOnce({
      item: {
        item_id: "item-6photos",
        title: "Bracelet",
        detail: "<p>desc</p>",
        price: 5000,
        stock: 1,
        modified: 1788157953,
        img1_origin: "https://img.example/1.jpg",
        img2_origin: "https://img.example/2.jpg",
        img3_origin: "https://img.example/3.jpg",
        img4_origin: "https://img.example/4.jpg",
        img5_origin: "https://img.example/5.jpg",
        img6_origin: "https://img.example/6.jpg",
      },
    });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const result = await adapter.getProduct("token", "item-6photos");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-base.test/1/items/detail/item-6photos",
      expect.anything(),
    );
    expect(result?.images).toHaveLength(6);
    expect(result?.images[5]).toBe("https://img.example/6.jpg");
  });

  it("reads an item's own categories and the ones above them", async () => {
    // Shapes from docs.thebase.in/api/item_categories/detail and /api/categories.
    const CATEGORIES = {
      categories: [
        { category_id: 1234, name: "メンズ", list_order: 1, number: 1, parent_number: 0, code: "0001" },
        { category_id: 1235, name: "トップス", list_order: 1, number: 2, parent_number: 1, code: "0001-0002" },
        { category_id: 1236, name: "Tシャツ", list_order: 1, number: 3, parent_number: 2, code: "0001-0002-0003" },
        { category_id: 1237, name: "レディーズ", list_order: 2, number: 4, parent_number: 0, code: "0004" },
      ],
    };
    const inCategories = (...ids: number[]) => ({ item_categories: ids.map((category_id, i) => ({ item_category_id: i, item_id: 1000, category_id })) });
    const adapter = new BaseAdapter(config);
    const fetchMock = mockFetchSequence([inCategories(1236), CATEGORIES]);
    vi.stubGlobal("fetch", fetchMock);
    expect(await adapter.getItemCategories("token", "1000")).toEqual({ own: ["Tシャツ"], above: ["トップス", "メンズ"] });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["https://api.example-base.test/1/item_categories/detail/1000", "https://api.example-base.test/1/categories"]);

    // In a category and in the one above it: only the most specific one is its own.
    vi.stubGlobal("fetch", mockFetchSequence([inCategories(1234, 1235, 1237), CATEGORIES]));
    expect(await adapter.getItemCategories("token", "1000")).toEqual({ own: ["トップス", "レディーズ"], above: ["メンズ"] });

    // In none: the shop's list is not asked for.
    const none = mockFetchSequence([{ item_categories: [] }]);
    vi.stubGlobal("fetch", none);
    expect(await adapter.getItemCategories("token", "1000")).toEqual({ own: [], above: [] });
    expect(none).toHaveBeenCalledTimes(1);
  });

  it("refuses createListing since BASE is always the source, not a sync target", async () => {
    const adapter = new BaseAdapter(config);
    await expect(adapter.createListing("token", {} as never)).rejects.toThrow(/not supported/);
  });

  it("listRecentSales fetches order_items from the detail endpoint, since the list endpoint has none", async () => {
    // Verified against BASE's own gist-hosted reference (gist.github.com/baseinc/9760824,
    // 9930892): GET /1/orders has no order_items at all; unique_key/ordered (Unix seconds)
    // are the only fields that matter here. order_items with real pricing only exist on
    // GET /1/orders/detail/:unique_key.
    const since = new Date("2026-08-01T00:00:00Z");
    const fetchMock = mockFetchSequence([
      { orders: [{ unique_key: "order-1", ordered: Math.floor(since.getTime() / 1000) + 3600 }] },
      {
        order: {
          unique_key: "order-1",
          ordered: Math.floor(since.getTime() / 1000) + 3600,
          order_items: [
            { item_id: 1000, amount: 2, total: 4000 },
            { item_id: 1001, amount: 1, total: 3000 },
          ],
        },
      },
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const sales = await adapter.listRecentSales("token", since);

    expect(sales).toHaveLength(2);
    expect(sales[0]).toMatchObject({
      channel: "base",
      externalProductId: "1000",
      externalOrderId: "order-1",
      quantitySold: 2,
      salePriceJpy: 4000,
    });
    expect(sales[1]).toMatchObject({ externalProductId: "1001", quantitySold: 1, salePriceJpy: 3000 });
    // Second fetch call must hit the detail endpoint with unique_key as a path segment.
    expect(fetchMock).toHaveBeenNthCalledWith(2, "https://api.example-base.test/1/orders/detail/order-1", expect.anything());
  });

  it("listRecentSales captures the buyer's own email/name from the order detail response, not order_receiver", async () => {
    const since = new Date("2026-08-01T00:00:00Z");
    const fetchMock = mockFetchSequence([
      { orders: [{ unique_key: "order-1", ordered: Math.floor(since.getTime() / 1000) + 3600 }] },
      {
        order: {
          unique_key: "order-1",
          ordered: Math.floor(since.getTime() / 1000) + 3600,
          order_items: [{ item_id: 1000, amount: 1, total: 4000 }],
          mail_address: "buyer@example.com",
          last_name: "山田",
          first_name: "太郎",
        },
      },
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const sales = await adapter.listRecentSales("token", since);

    expect(sales[0]).toMatchObject({ buyerEmail: "buyer@example.com", buyerName: "山田 太郎" });
  });

  it("listRecentSales skips the detail call of orders the caller already handled, and stops when told", async () => {
    const since = new Date("2026-08-01T00:00:00Z");
    const t = Math.floor(since.getTime() / 1000) + 60;
    const detail = (key: string) => ({ order: { unique_key: key, ordered: t, order_items: [{ item_id: 1, amount: 1, total: 100 }] } });
    const fetchMock = mockFetchSequence([
      { orders: [{ unique_key: "seen", ordered: t }, { unique_key: "new-1", ordered: t }, { unique_key: "new-2", ordered: t }] },
      detail("new-1"),
      detail("new-2"),
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const knownOrderIds = vi.fn().mockResolvedValue(new Set(["seen"]));
    let allowed = 1;
    const sales = await new BaseAdapter(config).listRecentSales("token", since, {
      knownOrderIds,
      canFetchMore: () => allowed-- > 0,
    });

    expect(knownOrderIds).toHaveBeenCalledWith(["seen", "new-1", "new-2"]);
    // list + one detail: "seen" skipped, "new-2" left for the next run.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sales.map((s) => s.externalOrderId)).toEqual(["new-1"]);
  });

  it("listRecentSales reads every page of a long list, 100 at a time", async () => {
    const since = new Date("2026-08-01T00:00:00Z");
    const t = Math.floor(since.getTime() / 1000) + 60;
    const page = (from: number, n: number) => ({ orders: Array.from({ length: n }, (_, i) => ({ unique_key: `o${from + i}`, ordered: t })) });
    // A new order arrived between the pages: the last one of page 1 comes again on page 2.
    const fetchMock = mockFetchSequence([page(0, 100), page(99, 3), { order: { unique_key: "o101", ordered: t, order_items: [{ item_id: 1, amount: 1, total: 100 }] } }]);
    vi.stubGlobal("fetch", fetchMock);
    const known = new Set(Array.from({ length: 101 }, (_, i) => `o${i}`));
    const sales = await new BaseAdapter(config).listRecentSales("token", since, { knownOrderIds: async () => known });
    expect(sales.map((s) => s.externalOrderId)).toEqual(["o101"]);
    const urls = fetchMock.mock.calls.map((c) => new URL(String(c[0])));
    expect(urls.slice(0, 2).map((u) => [u.searchParams.get("limit"), u.searchParams.get("offset")])).toEqual([["100", "0"], ["100", "100"]]);
  });

  it("listRecentSales does not read on past the period asked for", async () => {
    const since = new Date("2026-08-01T00:00:00Z");
    const fetchMock = mockFetchSequence([{ orders: Array.from({ length: 100 }, (_, i) => ({ unique_key: `o${i}`, ordered: Math.floor(since.getTime() / 1000) - i - 1 })) }]);
    vi.stubGlobal("fetch", fetchMock);
    expect(await new BaseAdapter(config).listRecentSales("token", since)).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("listRecentSales leaves out what was already cancelled, whole orders and single items", async () => {
    const since = new Date("2026-08-01T00:00:00Z");
    const t = Math.floor(since.getTime() / 1000) + 60;
    const item = (id: number, status: string) => ({ item_id: id, amount: 1, total: 100, status });
    const fetchMock = mockFetchSequence([
      { orders: [{ unique_key: "gone", ordered: t, dispatch_status: "cancelled" }, { unique_key: "part", ordered: t, dispatch_status: "ordered" }, { unique_key: "sent", ordered: t, dispatch_status: "dispatched" }, { unique_key: "late", ordered: t, dispatch_status: "ordered" }] },
      { order: { unique_key: "part", ordered: t, dispatch_status: "ordered", order_items: [item(1, "cancelled"), item(2, "ordered")] } },
      { order: { unique_key: "sent", ordered: t, dispatch_status: "dispatched", order_items: [item(3, "dispatched")] } },
      { order: { unique_key: "late", ordered: t, dispatch_status: "cancelled", order_items: [item(4, "ordered")] } },
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const sales = await new BaseAdapter(config).listRecentSales("token", since);
    expect(sales.map((s) => s.externalProductId)).toEqual(["2", "3"]);
  });

  it("listRecentSales leaves buyerEmail/buyerName undefined when the order detail response omits them", async () => {
    const since = new Date("2026-08-01T00:00:00Z");
    const fetchMock = mockFetchSequence([
      { orders: [{ unique_key: "order-1", ordered: Math.floor(since.getTime() / 1000) + 3600 }] },
      {
        order: {
          unique_key: "order-1",
          ordered: Math.floor(since.getTime() / 1000) + 3600,
          order_items: [{ item_id: 1000, amount: 1, total: 4000 }],
        },
      },
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const sales = await adapter.listRecentSales("token", since);

    expect(sales[0]!.buyerEmail).toBeUndefined();
    expect(sales[0]!.buyerName).toBeUndefined();
  });

  it("listRecentSales filters out orders older than `since` client-side, regardless of the server-side prefilter", async () => {
    const since = new Date("2026-08-01T00:00:00Z");
    const tooOld = Math.floor(since.getTime() / 1000) - 3600;
    const fetchMock = mockFetchSequence([{ orders: [{ unique_key: "stale-order", ordered: tooOld }] }]);
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const sales = await adapter.listRecentSales("token", since);

    expect(sales).toEqual([]);
    // Only the list call should have happened -- no detail call for a filtered-out order.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("listRecentSales returns an empty array when there are no recent orders", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([{ orders: [] }]));
    const adapter = new BaseAdapter(config);
    const sales = await adapter.listRecentSales("token", new Date());
    expect(sales).toEqual([]);
  });

  it("editItem sends only the given fields to /1/items/edit, and nothing when none is given", async () => {
    const fetchMock = mockFetchOnce({ item: {} });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new BaseAdapter(config);
    await adapter.editItem("at", "100000002", { title: "ストリートファイター6", price: 3500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example-base.test/1/items/edit");
    expect(init.method).toBe("POST");
    expect(init.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(form(init)).toEqual({ item_id: "100000002", title: "ストリートファイター6", price: "3500" });
    await adapter.editItem("at", "100000002", {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends every write as a form, which is the only body BASE reads (stock, hide)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ item: {} }), text: async () => "{}" });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new BaseAdapter(config);
    await adapter.setInventory("at", "100000002", 0);
    await adapter.delistProduct("at", "100000002");
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe("https://api.example-base.test/1/items/edit");
      expect(init.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
      expect(init.headers.Authorization).toBe("Bearer at");
    }
    expect(form(fetchMock.mock.calls[0]![1])).toEqual({ item_id: "100000002", stock: "0" });
    expect(form(fetchMock.mock.calls[1]![1])).toEqual({ item_id: "100000002", visible: "0" });
  });

  it("addItem creates the item once (a POST is never replayed) and returns its id", async () => {
    const fetchMock = mockFetchOnce({ item: { item_id: 98765, title: "PS4" } });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new BaseAdapter(config);
    const fields = { title: "PS4 ストリートファイター6", detail: "【商品の状態】未使用", price: 3500, stock: 1, identifier: "NL1111111122224333", visible: 1 as const };
    expect(await adapter.addItem("at", fields)).toBe("98765");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example-base.test/1/items/add");
    expect(init.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(form(init)).toEqual({ ...fields, price: "3500", stock: "1", visible: "1" });

    vi.stubGlobal("fetch", mockFetchOnce({ error: "busy" }, 503));
    await expect(adapter.addItem("at", fields)).rejects.toThrow(/BASE API error 503/);
    vi.stubGlobal("fetch", mockFetchOnce({ item: {} }));
    await expect(adapter.addItem("at", fields)).rejects.toThrow(/item_id/);
  });

  it("addImage gives BASE a photo URL for one slot", async () => {
    const fetchMock = mockFetchOnce({ item: {} });
    vi.stubGlobal("fetch", fetchMock);
    await new BaseAdapter(config).addImage("at", "98765", 2, "https://storage.example/p/2.jpg?token=t");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example-base.test/1/items/add_image");
    // The URL's own query string survives the form encoding.
    expect(form(init)).toEqual({ item_id: "98765", image_no: "2", image_url: "https://storage.example/p/2.jpg?token=t" });
  });

  it("reads photos by number, gaps included, and removes or adds one by number", async () => {
    const item = { item_id: 5, title: "t", detail: "d", price: 100, stock: 1, modified: 1, img1_origin: "https://b/1.jpg", img2_origin: null, img3_origin: "https://b/3.jpg" };
    let fetchMock = mockFetchOnce({ item });
    vi.stubGlobal("fetch", fetchMock);
    const read = await new BaseAdapter(config).getItemWithImageSlots("at", "5");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-base.test/1/items/detail/5");
    expect(read!.slots.slice(0, 4)).toEqual(["https://b/1.jpg", null, "https://b/3.jpg", null]);
    expect(read!.slots).toHaveLength(20);
    expect(read!.item.images).toEqual(["https://b/1.jpg", "https://b/3.jpg"]);

    fetchMock = mockFetchOnce({ item: { ...item, img3_origin: null } });
    vi.stubGlobal("fetch", fetchMock);
    const deleted = await new BaseAdapter(config).deleteImage("at", "5", 3);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-base.test/1/items/delete_image");
    expect(form(fetchMock.mock.calls[0]![1])).toEqual({ item_id: "5", image_no: "3" });
    expect(deleted.slots.slice(0, 3)).toEqual(["https://b/1.jpg", null, null]);

    fetchMock = mockFetchOnce({ item: { ...item, img2_origin: "https://b/new.jpg" } });
    vi.stubGlobal("fetch", fetchMock);
    const added = await new BaseAdapter(config).addImageToSlot("at", "5", 2, "https://storage.example/c.jpg?token=t");
    expect(form(fetchMock.mock.calls[0]![1])).toEqual({ item_id: "5", image_no: "2", image_url: "https://storage.example/c.jpg?token=t" });
    expect(added.slots[1]).toBe("https://b/new.jpg");

    vi.stubGlobal("fetch", mockFetchOnce({}));
    await expect(new BaseAdapter(config).deleteImage("at", "5", 1)).rejects.toThrow(/delete_image/);
  });

  it("finds an item created earlier by its 商品コード among the newest items", async () => {
    const fetchMock = mockFetchOnce({
      items: [
        { item_id: 2, title: "b", detail: "", price: 1, stock: 1, modified: 1, identifier: null },
        { item_id: 1, title: "a", detail: "", price: 1, stock: 1, modified: 1, identifier: "NLABC" },
      ],
      offset: 0,
      limit: 100,
    });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new BaseAdapter(config);
    expect(await adapter.findItemIdByIdentifier("at", "NLABC")).toBe("1");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-base.test/1/items?order=created&sort=desc&limit=100");
    vi.stubGlobal("fetch", mockFetchOnce({ items: [], offset: 0, limit: 100 }));
    expect(await adapter.findItemIdByIdentifier("at", "NLABC")).toBeNull();
  });

  it("throws BaseApiError on a non-2xx response", async () => {
    vi.stubGlobal("fetch", mockFetchOnce({ error: "unauthorized" }, 401));
    const adapter = new BaseAdapter(config);
    await expect(adapter.getInventory("token", "item-1")).rejects.toThrow(/BASE API error 401/);
  });

  it("fetches the connected shop's real shop_id via GET /1/users/me", async () => {
    const fetchMock = mockFetchOnce({ user: { shop_id: "my-real-shop" } });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new BaseAdapter(config);
    const shopId = await adapter.getAuthenticatedShopId("token");

    expect(shopId).toBe("my-real-shop");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-base.test/1/users/me",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer token" }) }),
    );
  });

  it("throws rather than returning a fallback id when the response has no shop_id", async () => {
    vi.stubGlobal("fetch", mockFetchOnce({ user: {} }));
    const adapter = new BaseAdapter(config);
    await expect(adapter.getAuthenticatedShopId("token")).rejects.toThrow(/shop_id/);
  });
});

describe("BaseAdapter.getOrderShipTo", () => {
  beforeEach(() => vi.unstubAllGlobals());
  const buyer = { first_name: "太郎", last_name: "見本", zip_code: "100-0001", prefecture: "東京都", address: "千代田区1-1", address2: "101", tel: "03-0000-0000", country_code: "JP" };
  const read = async (order: Record<string, unknown>) => {
    const fetchMock = mockFetchOnce({ order: { unique_key: "K1", dispatch_status: "ordered", payment: "creditcard", total: 8800, ...buyer, order_items: [], ...order } });
    vi.stubGlobal("fetch", fetchMock);
    const out = await new BaseAdapter(config).getOrderShipTo("at", "K1");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-base.test/1/orders/detail/K1");
    return out;
  };

  it("goes to the receiver, and to the buyer only when there is no receiver at all", async () => {
    const receiver = { ...buyer, first_name: "花子", zip_code: "150-0001", address: "渋谷区2-2", address2: "" };
    expect((await read({ order_receiver: receiver })).address).toEqual({
      name: "見本 花子", company: null, line1: "渋谷区2-2", line2: null, city: null, stateOrProvince: "東京都", postalCode: "150-0001", countryCode: "JP", phone: "03-0000-0000",
    });
    for (const none of [null, undefined, { first_name: "", address: null }]) expect((await read({ order_receiver: none })).address).toMatchObject({ name: "見本 太郎", line1: "千代田区1-1" });
    expect((await read({ order_receiver: { first_name: "花子", address: "" } })).address).toBeNull();
  });

  it("gives what the buyer asked for, without lines cancelled or already sent", async () => {
    const out = await read({
      remark: " 午前中に \n",
      delivery_date: "2026-12-30",
      delivery_time_zone: "0812",
      shipping_method: null,
      shipping_lines: [{ shipping_method: "宅急便" }],
      order_items: [
        { title: "指輪", variation: "サイズ11", amount: 2, status: "ordered", shipping_method: "宅急便", options: [{ option_name: "文字入れ", option_value: "T&H" }, { option_name: "包装", option_value: "" }] },
        { title: "取り消し", amount: 1, status: "cancelled", options: [] },
        { title: "送った分", amount: 1, status: "dispatched", options: null },
      ],
    });
    expect(out.base).toEqual({
      sent: false, notStarted: false, codTotalJpy: null, remark: "午前中に", deliveryDate: "2026-12-30", deliveryTimeZone: "0812", shippingMethods: ["宅急便"],
      items: [{ title: "指輪", variation: "サイズ11", quantity: 2, options: [{ name: "文字入れ", value: "T&H" }] }],
    });
  });

  it("says when the order must not go yet, and what to collect on delivery", async () => {
    expect(await read({ dispatch_status: "unpaid" })).toMatchObject({ unpaid: true, cancelled: false, base: { sent: false, notStarted: false } });
    expect(await read({ dispatch_status: "unshippable" })).toMatchObject({ unpaid: false, base: { notStarted: true } });
    expect(await read({ dispatch_status: "cancelled" })).toMatchObject({ cancelled: true });
    for (const sent of ["dispatched", "shipping"]) expect((await read({ dispatch_status: sent })).base.sent).toBe(true);
    expect((await read({ payment: "cod" })).base.codTotalJpy).toBe(8800);
  });
});

describe("BaseAdapter.getOrderCancelState", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("reads the order's dispatch_status and each item's status", async () => {
    const order = (dispatch: string, items: Array<[number, string]>) => ({
      order: { unique_key: "K1", ordered: 1, dispatch_status: dispatch, order_items: items.map(([item_id, status]) => ({ item_id, amount: 1, total: 100, status })) },
    });
    const adapter = new BaseAdapter(config);
    vi.stubGlobal("fetch", mockFetchOnce(order("cancelled", [[1, "cancelled"]])));
    expect(await adapter.getOrderCancelState("at", "K1")).toEqual({ cancelled: true, cancelledItemIds: [], shipped: false, shippedItemIds: [] });
    vi.stubGlobal("fetch", mockFetchOnce(order("ordered", [[1, "ordered"], [2, "cancelled"]])));
    expect(await adapter.getOrderCancelState("at", "K1")).toEqual({ cancelled: false, cancelledItemIds: ["2"], shipped: false, shippedItemIds: [] });
    const fetchMock = mockFetchOnce(order("dispatched", [[1, "dispatched"]]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await adapter.getOrderCancelState("at", "K1")).toEqual({ cancelled: false, cancelledItemIds: [], shipped: true, shippedItemIds: ["1"] });
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-base.test/1/orders/detail/K1");
  });

  it("tells sent orders from those waiting for money or for their turn, and one sent item from the rest", async () => {
    const adapter = new BaseAdapter(config);
    const state = async (dispatch_status: string, items: string[], dispatched: number | null = null) => {
      vi.stubGlobal("fetch", mockFetchOnce({ order: { unique_key: "K1", ordered: 1, dispatched, dispatch_status, order_items: items.map((status, i) => ({ item_id: i + 1, amount: 1, total: 100, status })) } }));
      return adapter.getOrderCancelState("at", "K1");
    };
    for (const waiting of ["ordered", "unpaid", "unshippable"]) expect((await state(waiting, ["ordered"])).shipped, waiting).toBe(false);
    expect((await state("shipping", ["ordered"])).shipped).toBe(true);
    expect((await state("dispatched", ["dispatched"], 1396509935)).shippedAt).toEqual(new Date(1396509935000));
    expect(await state("ordered", ["ordered", "dispatched"])).toMatchObject({ shipped: false, shippedItemIds: ["2"] });
  });

  it("calls an item cancelled or sent only when all its lines in the order are", async () => {
    const adapter = new BaseAdapter(config);
    const state = async (lines: Array<[number, string]>) => {
      vi.stubGlobal("fetch", mockFetchOnce({ order: { unique_key: "K1", ordered: 1, dispatch_status: "ordered", order_items: lines.map(([item_id, status]) => ({ item_id, amount: 1, total: 100, status })) } }));
      return adapter.getOrderCancelState("at", "K1");
    };
    expect(await state([[1, "cancelled"], [1, "ordered"], [2, "ordered"]])).toMatchObject({ cancelled: false, cancelledItemIds: [], shippedItemIds: [] });
    expect(await state([[1, "dispatched"], [1, "ordered"], [2, "ordered"]])).toMatchObject({ shippedItemIds: [] });
    expect(await state([[1, "cancelled"], [1, "dispatched"], [2, "cancelled"], [2, "cancelled"], [3, "ordered"]])).toMatchObject({ cancelledItemIds: ["2"], shippedItemIds: ["1"] });
  });
});
