import { beforeEach, describe, expect, it, vi } from "vitest";
import { EbayAdapter, EbayApiError } from "./client.js";

const config = {
  clientId: "cid",
  clientSecret: "secret",
  ruName: "my-ru-name",
  merchantLocationKey: "loc-1",
  apiBaseUrl: "https://api.example-ebay.test",
  authBaseUrl: "https://auth.example-ebay.test",
  identityApiBaseUrl: "https://apiz.example-ebay.test",
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function createdResponse(locationId: string) {
  return {
    ok: true,
    status: 201,
    json: async () => ({}),
    text: async () => "",
    headers: { get: (name: string) => (name === "Location" ? `https://api.example-ebay.test/x/${locationId}` : null) },
  };
}

describe("EbayAdapter", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds the authorization URL against the RuName redirect", () => {
    const adapter = new EbayAdapter(config);
    const url = new URL(adapter.getAuthorizationUrl("state1", "unused"));
    expect(url.origin + url.pathname).toBe("https://auth.example-ebay.test/oauth2/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe("my-ru-name");
  });

  it("uploads a photo to eBay's picture servers as multipart with the file in the \"image\" part", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg", expirationDate: "2027-01-20T00:00:00.000Z" }, 201),
    );
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new EbayAdapter(config);
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const result = await adapter.uploadImage("tok", bytes, "image/jpeg", "1.jpg");
    expect(result).toEqual({ imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg", expiresAt: "2027-01-20T00:00:00.000Z" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example-ebay.test/commerce/media/v1_beta/image/create_image_from_file");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: "Bearer tok" });
    const form = init.body as FormData;
    const file = form.get("image") as File;
    expect(file.type).toBe("image/jpeg");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(jsonResponse({ errors: [{ errorId: 190203 }] }, 400));
    await expect(adapter.uploadImage("tok", bytes, "image/jpeg", "1.jpg")).rejects.toBeInstanceOf(EbayApiError);
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 201));
    await expect(adapter.uploadImage("tok", bytes, "image/jpeg", "1.jpg")).rejects.toThrow(/no picture URL/);
  });

  it("creates an inventory item, offer, and publishes it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({})) // PUT inventory_item
      .mockResolvedValueOnce(jsonResponse({ offers: [] })) // GET offer?sku= (none exist yet)
      .mockResolvedValueOnce(jsonResponse({ offerId: "offer-1" })) // POST offer
      .mockResolvedValueOnce(jsonResponse({})); // POST publish
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const result = await adapter.createListing("token", {
      productId: "p1",
      sku: "SKU-1",
      titleEn: "Vintage Jacket",
      descriptionHtmlEn: "<p>desc</p>",
      priceUsd: 49.99,
      quantity: 2,
      images: ["https://img.example/1.jpg"],
      categoryId: "12345",
      itemSpecifics: { Brand: "Unknown", Size: null },
      condition: "USED_GOOD",
    });

    expect(result.externalId).toBe("SKU-1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://api.example-ebay.test/sell/inventory/v1/inventory_item/SKU-1",
      expect.objectContaining({ method: "PUT" }),
    );
    const offerCallBody = JSON.parse((fetchMock.mock.calls[2]?.[1] as RequestInit).body as string);
    expect(offerCallBody.pricingSummary.price.value).toBe("49.99");
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "https://api.example-ebay.test/sell/inventory/v1/offer/offer-1/publish",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("creates a new offer when eBay's getOffers 404s for a SKU with no offer yet (confirmed live behavior, not an empty array)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({})) // PUT inventory_item
      .mockResolvedValueOnce(jsonResponse({ errors: [{ errorId: 25713, message: "This Offer is not available." }] }, 404)) // GET offer?sku=
      .mockResolvedValueOnce(jsonResponse({ offerId: "offer-1" })) // POST offer
      .mockResolvedValueOnce(jsonResponse({})); // POST publish
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const result = await adapter.createListing("token", {
      productId: "p1",
      sku: "SKU-1",
      titleEn: "Vintage Jacket",
      descriptionHtmlEn: "<p>desc</p>",
      priceUsd: 49.99,
      quantity: 2,
      images: [],
      categoryId: "12345",
      itemSpecifics: {},
      condition: "NEW",
    });

    expect(result.externalId).toBe("SKU-1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://api.example-ebay.test/sell/inventory/v1/offer",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("puts the seller's own ship-from place and policies on the offer, not the app's", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ offers: [] }))
      .mockResolvedValueOnce(jsonResponse({ offerId: "o1" }))
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    await new EbayAdapter(config).createListing("token", {
      productId: "p1", sku: "SKU-1", titleEn: "T", descriptionHtmlEn: "<p>d</p>", priceUsd: 10, quantity: 1, images: [], categoryId: "1", itemSpecifics: {}, condition: "NEW",
      ebay: { merchantLocationKey: "shop-1", fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
    });
    expect(JSON.parse((fetchMock.mock.calls[2]?.[1] as RequestInit).body as string)).toMatchObject({
      merchantLocationKey: "shop-1",
      listingPolicies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
    });
  });

  it("reuses an existing offer instead of creating a duplicate", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({})) // PUT inventory_item
      .mockResolvedValueOnce(jsonResponse({ offers: [{ offerId: "existing-offer", sku: "SKU-1" }] })) // GET offer?sku=
      .mockResolvedValueOnce(jsonResponse({})) // PUT offer/existing-offer
      .mockResolvedValueOnce(jsonResponse({})); // POST publish
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const result = await adapter.createListing("token", {
      productId: "p1",
      sku: "SKU-1",
      titleEn: "Vintage Jacket",
      descriptionHtmlEn: "<p>desc</p>",
      priceUsd: 49.99,
      quantity: 2,
      images: [],
      categoryId: "12345",
      itemSpecifics: {},
      condition: "NEW",
    });

    expect(result.externalId).toBe("SKU-1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://api.example-ebay.test/sell/inventory/v1/offer/existing-offer",
      expect.objectContaining({ method: "PUT" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "https://api.example-ebay.test/sell/inventory/v1/offer/existing-offer/publish",
      expect.objectContaining({ method: "POST" }),
    );
  });

  describe("a first listing whose answer never came back", () => {
    const input = {
      productId: "p1", sku: "SKU-1", titleEn: "T", descriptionHtmlEn: "<p>d</p>", priceUsd: 10, quantity: 1, images: [], categoryId: "1", itemSpecifics: {}, condition: "NEW" as const,
    };
    const offer = (listingStatus?: string) => ({
      offers: [{ offerId: "o1", sku: "SKU-1", ...(listingStatus ? { status: "PUBLISHED", listing: { listingId: "11", listingStatus } } : { status: "UNPUBLISHED" }) }],
    });
    /** eBay: what each look at the offer finds, and what the publish request gets. */
    function ebay(looks: object[], publish: () => unknown) {
      const calls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        const call = `${init?.method ?? "GET"} ${url.split("/v1/")[1]}`;
        calls.push(call);
        if (call.endsWith("/publish")) return publish();
        return jsonResponse(call.startsWith("GET offer") ? looks.shift()! : {});
      }));
      return calls;
    }
    const never = () => {
      throw new Error("published twice");
    };

    it.each(["ACTIVE", "OUT_OF_STOCK"])("is taken as listed on the next attempt (%s), with the current content sent", async (status) => {
      const calls = ebay([offer(status)], never);
      expect(await new EbayAdapter(config).createListing("token", input)).toEqual({ externalId: "SKU-1" });
      expect(calls).toEqual(["PUT inventory_item/SKU-1", "GET offer?sku=SKU-1", "PUT offer/o1"]);
    });

    it("lists again when the earlier listing has ended", async () => {
      const calls = ebay([offer("ENDED")], () => jsonResponse({ listingId: "12" }));
      await new EbayAdapter(config).createListing("token", input);
      expect(calls.at(-1)).toBe("POST offer/o1/publish");
    });

    it.each([
      ["no answer", () => Promise.reject(new TypeError("fetch failed"))],
      ["a fault on eBay's side", () => jsonResponse({ errors: [{ errorId: 25001, message: "A system error has occurred." }] }, 500)],
    ])("after %s, looks whether it was listed", async (_, publish) => {
      ebay([offer(), offer("ACTIVE")], publish);
      expect(await new EbayAdapter(config).createListing("token", input)).toEqual({ externalId: "SKU-1" });
      ebay([offer(), offer()], publish);
      await expect(new EbayAdapter(config).createListing("token", input)).rejects.toThrow(/fetch failed|25001/);
    });

    it("does not look again when eBay refused it", async () => {
      const calls = ebay([offer()], () => jsonResponse({ errors: [{ errorId: 25002, message: "A user error has occurred." }] }, 400));
      await expect(new EbayAdapter(config).createListing("token", input)).rejects.toThrow("25002");
      expect(calls.at(-1)).toBe("POST offer/o1/publish");
    });
  });

  describe("what eBay would charge for listing it", () => {
    const input = {
      productId: "p1", sku: "SKU-1", titleEn: "T", descriptionHtmlEn: "<p>d</p>", priceUsd: 10, quantity: 1, images: [], categoryId: "1", itemSpecifics: {}, condition: "NEW" as const,
      maxListingFeeUsdCents: 35,
    };
    const fee = (feeType: string, value: string, currency = "USD") => ({ feeType, amount: { value, currency }, promotionalDiscount: { value: "0.0", currency } });
    const answer = (...fees: object[]) => () => jsonResponse({ feeSummaries: [{ marketplaceId: "EBAY_US", fees }] });
    function ebay(fees: () => unknown) {
      const calls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        const call = `${init?.method ?? "GET"} ${url.split("/v1/")[1]}`;
        calls.push(call);
        if (call === "POST offer/get_listing_fees") {
          expect(JSON.parse(init!.body as string)).toEqual({ offers: [{ offerId: "o1" }] });
          return fees();
        }
        return jsonResponse(call.startsWith("GET offer") ? { offers: [{ offerId: "o1", sku: "SKU-1", status: "UNPUBLISHED" }] } : {});
      }));
      return calls;
    }
    const list = (over: object = {}) => new EbayAdapter(config).createListing("token", { ...input, ...over });

    it("is asked before publishing, and a free or usual listing goes out", async () => {
      const calls = ebay(answer(fee("InsertionFee", "0.0"), fee("ListingFee", "0.0")));
      expect(await list()).toEqual({ externalId: "SKU-1", listingFeeUsdCents: 0 });
      expect(calls.slice(-2)).toEqual(["POST offer/get_listing_fees", "POST offer/o1/publish"]);
      // ListingFee is the total: the same $0.35 is not counted twice.
      ebay(answer(fee("InsertionFee", "0.35"), fee("ListingFee", "0.35")));
      expect(await list()).toEqual({ externalId: "SKU-1", listingFeeUsdCents: 35 });
    });

    it("stops a dearer one before it is listed, until that amount is accepted", async () => {
      const calls = ebay(answer(fee("InsertionFee", "20.0"), fee("ListingFee", "20.0")));
      await expect(list()).rejects.toMatchObject({ name: "ListingFeeTooHighError", usdCents: 2000 });
      await expect(list({ maxListingFeeUsdCents: 1999 })).rejects.toMatchObject({ usdCents: 2000 });
      expect(calls.filter((c) => c.endsWith("/publish"))).toEqual([]);
      expect(await list({ maxListingFeeUsdCents: 2000 })).toEqual({ externalId: "SKU-1", listingFeeUsdCents: 2000 });
    });

    it("adds the fees up when eBay gives no total", async () => {
      ebay(answer(fee("InsertionFee", "0.35"), fee("SubtitleFee", "1.5"), fee("BoldFee", "0.0")));
      await expect(list()).rejects.toMatchObject({ usdCents: 185 });
    });

    it.each([
      ["an error", () => jsonResponse({ errors: [{ errorId: 25709, message: "Invalid offer." }] }, 400)],
      ["no fees", () => jsonResponse({ feeSummaries: [] })],
      ["another currency", answer(fee("ListingFee", "20.0", "GBP"))],
      ["an amount that is no number", answer(fee("ListingFee", "n/a"))],
    ])("lists as before when eBay answers with %s", async (_, fees) => {
      const calls = ebay(fees);
      expect(await list()).toEqual({ externalId: "SKU-1" });
      expect(calls.at(-1)).toBe("POST offer/o1/publish");
    });
  });

  it("never asserts a null item specific as a real aspect value", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ offers: [] }))
      .mockResolvedValueOnce(jsonResponse({ offerId: "offer-1" }))
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.createListing("token", {
      productId: "p1",
      sku: "SKU-2",
      titleEn: "Bag",
      descriptionHtmlEn: "<p>desc</p>",
      priceUsd: 10,
      quantity: 1,
      images: [],
      categoryId: "1",
      itemSpecifics: { Brand: "Coach", Material: null },
      condition: "USED_GOOD",
    });

    const inventoryCallBody = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(inventoryCallBody.product.aspects).toEqual({ Brand: ["Coach"] });
    expect(inventoryCallBody.product.aspects.Material).toBeUndefined();
  });

  it("gets an application access token via client_credentials", async () => {
    const tokenMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "app-token", expires_in: 7200 }));
    vi.stubGlobal("fetch", tokenMock);

    const adapter = new EbayAdapter(config);
    const token = await adapter.getApplicationAccessToken();

    expect(token).toBe("app-token");
    const body = (tokenMock.mock.calls[0]?.[1] as RequestInit).body as URLSearchParams;
    expect(body.get("grant_type")).toBe("client_credentials");
  });

  it("suggests real eBay categories for a query via the Taxonomy API", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        categorySuggestions: [
          {
            category: { categoryId: "10364", categoryName: "Bracelets" },
            categoryTreeNodeAncestors: [
              { categoryName: "Fine Jewelry", categoryTreeNodeLevel: 2 },
              { categoryName: "Jewelry & Watches", categoryTreeNodeLevel: 1 },
            ],
          },
          { category: { categoryId: "1", categoryName: "Other" } },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const suggestions = await adapter.suggestCategories("app-token", "silver bracelet");

    expect(suggestions).toEqual([
      { ebayCategoryId: "10364", label: "Bracelets", path: "Jewelry & Watches > Fine Jewelry" },
      { ebayCategoryId: "1", label: "Other", path: "" },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=silver"),
      expect.objectContaining({ headers: { Authorization: "Bearer app-token" } }),
    );
  });

  it("returns only the required aspects for a category, ignoring optional/recommended ones", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        aspects: [
          { localizedAspectName: "Brand", aspectConstraint: { aspectRequired: true } },
          { localizedAspectName: "Type", aspectConstraint: { aspectRequired: true } },
          { localizedAspectName: "Color", aspectConstraint: { aspectRequired: false } },
          { localizedAspectName: "Occasion" }, // aspectConstraint entirely absent — treat as not required
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const required = await adapter.getRequiredItemAspects("app-token", "262003");

    expect(required).toEqual(["Brand", "Type"]);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category?category_id=262003"),
      expect.objectContaining({ headers: { Authorization: "Bearer app-token" } }),
    );
  });

  it("getItemAspectSpecs returns eBay's mode, cardinality and values per aspect", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        aspects: [
          {
            localizedAspectName: "Type",
            aspectConstraint: { aspectRequired: true, aspectMode: "SELECTION_ONLY", itemToAspectCardinality: "SINGLE" },
            aspectValues: [{ localizedValue: "Bangle" }, { localizedValue: "Beaded" }],
          },
          { localizedAspectName: "Main Stone", aspectConstraint: { aspectRequired: true, aspectMode: "FREE_TEXT", itemToAspectCardinality: "MULTI" } },
          { localizedAspectName: "Color" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const specs = await new EbayAdapter(config).getItemAspectSpecs("app-token", "261988");

    expect(specs).toEqual([
      { name: "Type", required: true, selectionOnly: true, multi: false, values: ["Bangle", "Beaded"] },
      { name: "Main Stone", required: true, selectionOnly: false, multi: true, values: [] },
      { name: "Color", required: false, selectionOnly: false, multi: false, values: [] },
    ]);
  });

  it("getConditionPolicies says which conditions need details of their own (a trading card's grade)", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        itemConditionPolicies: [
          {
            categoryId: "183454",
            itemConditions: [
              { conditionId: "2750", conditionDescription: "Graded", conditionDescriptors: [{ conditionDescriptorId: "27501", conditionDescriptorConstraint: { usage: "REQUIRED" } }] },
              { conditionId: "3000", conditionDescription: "Used", conditionDescriptors: [{ conditionDescriptorId: "1", conditionDescriptorConstraint: { mode: "FREE_TEXT" } }] },
              { conditionId: "1000", conditionDescription: "New" },
            ],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const conditions = await new EbayAdapter(config).getConditionPolicies("app-token", "183454");

    expect(conditions).toEqual([
      { conditionId: "2750", conditionDescription: "Graded", needsDetails: true },
      { conditionId: "3000", conditionDescription: "Used", needsDetails: false },
      { conditionId: "1000", conditionDescription: "New", needsDetails: false },
    ]);
  });

  it("getRequiredItemAspects survives a transient 500 via fetchWithRetry instead of failing the whole publish preflight", async () => {
    // Called before every publish/update (see ebay-sync-worker's publish()) -- before this
    // was routed through fetchWithRetry, one transient 500 here failed the entire attempt
    // and sent it through the full SQS-redelivery/DLQ cycle (minutes of delay) for what a
    // single automatic retry would have resolved immediately.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ errors: [{ message: "temporary" }] }, 500))
      .mockResolvedValueOnce(jsonResponse({ aspects: [{ localizedAspectName: "Brand", aspectConstraint: { aspectRequired: true } }] }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const required = await adapter.getRequiredItemAspects("app-token", "262003");

    expect(required).toEqual(["Brand"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("creates a notification destination and returns its id from the Location header", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(createdResponse("dest-123"));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const result = await adapter.createNotificationDestination(
      "app-token",
      "AI EC Platform",
      "https://api.example.com/webhooks/ebay/notifications",
      "verify-me",
    );

    expect(result).toEqual({ destinationId: "dest-123" });
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.deliveryConfig.verificationToken).toBe("verify-me");
  });

  it("creates a notification subscription and returns its id", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(createdResponse("sub-456"));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const result = await adapter.createNotificationSubscription("app-token", "LISTING", "dest-123");

    expect(result).toEqual({ subscriptionId: "sub-456" });
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body).toMatchObject({ topicId: "LISTING", destinationId: "dest-123" });
  });

  it("updates the notification config with an alert email", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, status: 204, json: async () => ({}), text: async () => "" });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.updateNotificationConfig("app-token", "ops@example.com");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-ebay.test/commerce/notification/v1/config",
      expect.objectContaining({ method: "PUT" }),
    );
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body).toEqual({ alertEmail: "ops@example.com" });
  });

  it("fetches the notification public key by id", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ algorithm: "ECDSA", digest: "SHA1", key: "abc" }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const key = await adapter.getNotificationPublicKey("app-token", "key-1");

    expect(key).toEqual({ algorithm: "ECDSA", digest: "SHA1", key: "abc" });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-ebay.test/commerce/notification/v1/public_key/key-1",
      expect.objectContaining({ headers: { Authorization: "Bearer app-token" } }),
    );
  });

  it("fetches the connected account's immutable eBay userId from the distinct apiz.* Identity API host", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ userId: "007ABCxyeBay", username: "some_seller" }),
      text: async () => "",
    });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const userId = await adapter.getAuthenticatedUserId("user-token");

    expect(userId).toBe("007ABCxyeBay");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://apiz.example-ebay.test/commerce/identity/v1/user/",
      expect.objectContaining({ headers: { Authorization: "Bearer user-token" } }),
    );
  });

  it("throws rather than returning a fallback id when the Identity API response has no userId", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => "{}",
    });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await expect(adapter.getAuthenticatedUserId("user-token")).rejects.toThrow(/userId/);
  });

  it("throws when the Identity API call itself fails (e.g. missing commerce.identity.readonly scope)", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 403, text: async () => "insufficient_scope" });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await expect(adapter.getAuthenticatedUserId("user-token")).rejects.toThrow(/403/);
  });

  it("subscribes to FixedPriceTransaction Platform Notifications via the Trading API", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => "<Ack>Success</Ack>" });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.subscribeToFixedPriceTransactionNotifications(
      "iaf-token",
      "https://api.example.com/webhooks/ebay/platform-notifications",
      "ops@example.com",
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-ebay.test/ws/api.dll",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "X-EBAY-API-CALL-NAME": "SetNotificationPreferences",
          "X-EBAY-API-IAF-TOKEN": "iaf-token",
        }),
      }),
    );
    const body = (fetchMock.mock.calls[0]?.[1] as RequestInit).body as string;
    expect(body).toContain("<ApplicationURL>https://api.example.com/webhooks/ebay/platform-notifications</ApplicationURL>");
    expect(body).toContain("<AlertEmail>mailto://ops@example.com</AlertEmail>");
    expect(body).toContain("<EventType>FixedPriceTransaction</EventType>");
  });

  it("throws when the Trading API acknowledges the subscription request with a Failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => "<Ack>Failure</Ack><Errors>...</Errors>" });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await expect(
      adapter.subscribeToFixedPriceTransactionNotifications("iaf-token", "https://api.example.com/hook", "ops@example.com"),
    ).rejects.toThrow();
  });

  it("creates a fulfillment policy and returns its id", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ fulfillmentPolicyId: "fp-1" }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const id = await adapter.createFulfillmentPolicy("token", "Standard Shipping");

    expect(id).toBe("fp-1");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-ebay.test/sell/account/v1/fulfillment_policy",
      expect.objectContaining({ method: "POST" }),
    );
    // The price has the shipping in it: the buyer is not charged for it again.
    const sent = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    expect(sent.shippingOptions[0].shippingServices).toEqual([expect.objectContaining({ freeShipping: true, shippingCost: { value: "0.0", currency: "USD" } })]);
  });

  it("createShippingFulfillment posts the line item, quantity, and tracking info to eBay's Fulfillment API", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, status: 201, text: async () => "", json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.createShippingFulfillment("token", "order-1", "li-1", 2, "1234-5678 90", "Japan Post");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-ebay.test/sell/fulfillment/v1/order/order-1/shipping_fulfillment",
      expect.objectContaining({ method: "POST" }),
    );
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    expect(body.lineItems).toEqual([{ lineItemId: "li-1", quantity: 2 }]);
    expect(body.trackingNumber).toBe("1234567890");
    expect(body.shippingCarrierCode).toBe("JapanPost");
    expect(typeof body.shippedDate).toBe("string");
  });

  it("createShippingFulfillment sends every line of an order that holds one product twice", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    await new EbayAdapter(config).createShippingFulfillment("token", "order-1", "li-1*1,li-2*2", 3, "EN123456789JP", "Japan Post");
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).lineItems).toEqual([{ lineItemId: "li-1", quantity: 1 }, { lineItemId: "li-2", quantity: 2 }]);
  });

  it("createShippingFulfillment throws eBay's own error when the request is rejected", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 400, text: async () => '{"errors":[{"message":"Invalid carrier"}]}' });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await expect(adapter.createShippingFulfillment("token", "order-1", "li-1", 1, "123", "Bogus Carrier")).rejects.toMatchObject({ isRefusal: true });
  });

  it("hasShippingFulfillment finds the same number on the same line item only", async () => {
    const answer = { total: 1, fulfillments: [{ fulfillmentId: "EN123456789JP", shipmentTrackingNumber: "EN123456789JP", lineItems: [{ lineItemId: "li-1", quantity: 1 }] }] };
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse(answer));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new EbayAdapter(config);
    expect(await adapter.hasShippingFulfillment("token", "order-1", "li-1", "EN 123 456 789 JP")).toBe(true);
    expect(await adapter.hasShippingFulfillment("token", "order-1", "li-2", "EN123456789JP")).toBe(false);
    // An order whose two lines of one product were added together.
    expect(await adapter.hasShippingFulfillment("token", "order-1", "li-0*1,li-1*2", "EN123456789JP")).toBe(true);
    expect(await adapter.hasShippingFulfillment("token", "order-1", "li-0*1,li-11*2", "EN123456789JP")).toBe(false);
    expect(await adapter.hasShippingFulfillment("token", "order-1", "li-1", "EN000000000JP")).toBe(false);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-ebay.test/sell/fulfillment/v1/order/order-1/shipping_fulfillment");
  });

  it.each([
    [400, true],
    [404, true],
    [401, false],
    [403, false],
    [429, false],
    [500, false],
    [503, false],
  ])("an answer %i is a refusal: %s", (status, refusal) => {
    expect(new EbayApiError(status, "x").isRefusal).toBe(refusal);
  });

  it("creates a payment policy and returns its id", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ paymentPolicyId: "pp-1" }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const id = await adapter.createPaymentPolicy("token", "Standard Payment");

    expect(id).toBe("pp-1");
  });

  it("creates a return policy and returns its id", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ returnPolicyId: "rp-1" }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const id = await adapter.createReturnPolicy("token", "30 Day Returns");

    expect(id).toBe("rp-1");
  });

  it("reuses the existing policy when eBay rejects a create as a duplicate", async () => {
    const duplicate = JSON.stringify({
      errors: [{
        errorId: 20400,
        domain: "API_ACCOUNT",
        category: "REQUEST",
        message: "Invalid request.",
        longMessage: "Duplicate Policy",
        parameters: [{ name: "duplicatePolicyId", value: "6248408000" }],
      }],
    });
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 400, text: async () => duplicate });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    expect(await adapter.createFulfillmentPolicy("token", "Standard Shipping")).toBe("6248408000");
    expect(await adapter.createPaymentPolicy("token", "Standard Payment")).toBe("6248408000");
    expect(await adapter.createReturnPolicy("token", "30 Day Returns")).toBe("6248408000");
  });

  it("reuses the existing policy when eBay rejects a create because the name is taken", async () => {
    const duplicateName = JSON.stringify({
      errors: [{
        errorId: 20400,
        longMessage: "This policy already exists",
        parameters: [
          { name: "DuplicateProfileName", value: "Standard Shipping" },
          { name: "Shipping Profile Id", value: "6248410000" },
          { name: "DuplicateProfileType", value: "SHIPPING" },
          { name: "DuplicateProfileId", value: "6248410000" },
        ],
      }],
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400, text: async () => duplicateName }));

    const adapter = new EbayAdapter(config);
    expect(await adapter.createFulfillmentPolicy("token", "Standard Shipping")).toBe("6248410000");
  });

  it("still throws any other policy-create error", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ errors: [{ errorId: 20403, message: "Invalid shipping service" }] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await expect(adapter.createFulfillmentPolicy("token", "Standard Shipping")).rejects.toThrow(/20403/);
  });

  it("includes listing policy ids on the offer when configured", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ offers: [] }))
      .mockResolvedValueOnce(jsonResponse({ offerId: "offer-1" }))
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter({
      ...config,
      fulfillmentPolicyId: "fp-1",
      paymentPolicyId: "pp-1",
      returnPolicyId: "rp-1",
    });
    await adapter.createListing("token", {
      productId: "p1",
      sku: "SKU-3",
      titleEn: "Item",
      descriptionHtmlEn: "<p>d</p>",
      priceUsd: 20,
      quantity: 1,
      images: [],
      categoryId: "1",
      itemSpecifics: {},
      condition: "NEW",
    });

    const offerCallBody = JSON.parse((fetchMock.mock.calls[2]?.[1] as RequestInit).body as string);
    expect(offerCallBody.listingPolicies).toEqual({
      fulfillmentPolicyId: "fp-1",
      paymentPolicyId: "pp-1",
      returnPolicyId: "rp-1",
    });
  });

  it("creates an inventory location with the given address", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.createInventoryLocation("token", "osaka-main", {
      addressLine1: "Nagata 3-8-15-415",
      city: "Osaka-shi Joto-ku",
      stateOrProvince: "Osaka",
      postalCode: "536-0022",
      country: "JP",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example-ebay.test/sell/inventory/v1/location/osaka-main",
      expect.objectContaining({ method: "POST" }),
    );
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.location.address.postalCode).toBe("536-0022");
    expect(body.merchantLocationStatus).toBe("ENABLED");
  });

  it("updateListing sends an explicit condition instead of hardcoding NEW", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          sku: "SKU-1",
          condition: "NEW",
          product: { title: "Existing Title", description: "<p>existing</p>", imageUrls: [] },
          availability: { shipToLocationAvailability: { quantity: 9 } },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.updateListing("token", "SKU-1", { condition: "USED_VERY_GOOD" });

    const body = JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string);
    expect(body.condition).toBe("USED_VERY_GOOD");
  });

  it("updateListing carries over the current condition when none is specified", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          sku: "SKU-1",
          condition: "USED_GOOD",
          product: { title: "Existing Title", description: "<p>existing</p>", imageUrls: [] },
          availability: { shipToLocationAvailability: { quantity: 9 } },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.updateListing("token", "SKU-1", { titleEn: "New Title" });

    const body = JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string);
    expect(body.condition).toBe("USED_GOOD");
  });

  it("updateListing adds item specifics to the listing's own when asked to", async () => {
    const listing = () =>
      jsonResponse({ sku: "SKU-1", condition: "NEW", product: { title: "T", description: "d", imageUrls: [], aspects: { Type: ["Bracelet"], Metal: ["Unknown"] } }, availability: { shipToLocationAvailability: { quantity: 1 } } });
    const fetchMock = vi.fn().mockResolvedValueOnce(listing()).mockResolvedValueOnce(jsonResponse({})).mockResolvedValueOnce(listing()).mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new EbayAdapter(config);
    await adapter.updateListing("token", "SKU-1", { itemSpecifics: { Metal: "Silver" }, mergeItemSpecifics: true });
    await adapter.updateListing("token", "SKU-1", { itemSpecifics: { Metal: "Silver" } });
    const aspects = [1, 3].map((i) => JSON.parse((fetchMock.mock.calls[i]?.[1] as RequestInit).body as string).product.aspects);
    expect(aspects).toEqual([{ Type: ["Bracelet"], Metal: ["Silver"] }, { Metal: ["Silver"] }]);
  });

  it("updateListing carries over existing item-specific aspects when none are specified", async () => {
    // Regression: eBay's PUT inventory_item is a full replace, not a merge. A quantity-only
    // update that omitted `aspects` had silently wiped a category-required aspect (Type),
    // breaking the listing with errorId 25002 on the next republish -- confirmed live.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          sku: "SKU-1",
          condition: "USED_EXCELLENT",
          product: {
            title: "Existing Title",
            description: "<p>existing</p>",
            imageUrls: [],
            aspects: { Type: ["Bracelet"], Brand: ["Unbranded"] },
          },
          availability: { shipToLocationAvailability: { quantity: 9 } },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.updateListing("token", "SKU-1", { titleEn: "New Title" });

    const body = JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string);
    expect(body.product.aspects).toEqual({ Type: ["Bracelet"], Brand: ["Unbranded"] });
  });

  describe("updateListing on the offer (eBay replaces it whole)", () => {
    const LIVE_OFFER = {
      offerId: "offer-1",
      sku: "SKU-1",
      marketplaceId: "EBAY_US",
      format: "FIXED_PRICE",
      status: "PUBLISHED",
      listing: { listingId: "1100", listingStatus: "ACTIVE" },
      availableQuantity: 1,
      categoryId: "261988",
      listingDescription: "<p>old</p>",
      listingDuration: "GTC",
      listingStartDate: "2026-12-01T00:00:00Z",
      listingPolicies: { fulfillmentPolicyId: "f", paymentPolicyId: "p", returnPolicyId: "r" },
      merchantLocationKey: "loc",
      pricingSummary: { price: { value: "10.0", currency: "USD" }, originalRetailPrice: { value: "30.0", currency: "USD" } },
      tax: { applyTax: false },
    };
    const itemOnEbay = {
      sku: "SKU-1",
      locale: "en_US",
      condition: "USED_GOOD",
      product: { title: "T", description: "<p>old</p>", imageUrls: [] },
      availability: { shipToLocationAvailability: { quantity: 1 } },
    };
    const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

    it("a price change sends back every field eBay requires, not the price alone", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ offers: [LIVE_OFFER] })).mockResolvedValueOnce(jsonResponse({}));
      vi.stubGlobal("fetch", fetchMock);
      await new EbayAdapter(config).updateListing("token", "SKU-1", { priceUsd: 12.5 });
      expect(fetchMock.mock.calls[1]![0]).toBe("https://api.example-ebay.test/sell/inventory/v1/offer/offer-1");
      expect(bodyOf(fetchMock.mock.calls[1]!)).toEqual({
        categoryId: "261988",
        listingDescription: "<p>old</p>",
        listingDuration: "GTC",
        listingPolicies: LIVE_OFFER.listingPolicies,
        merchantLocationKey: "loc",
        pricingSummary: { price: { value: "12.50", currency: "USD" }, originalRetailPrice: { value: "30.0", currency: "USD" } },
        tax: { applyTax: false },
      });
    });

    it("a new description reaches the listing itself, at the price it has", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(itemOnEbay))
        .mockResolvedValueOnce(jsonResponse({}))
        .mockResolvedValueOnce(jsonResponse({ offers: [LIVE_OFFER] }))
        .mockResolvedValueOnce(jsonResponse({}));
      vi.stubGlobal("fetch", fetchMock);
      await new EbayAdapter(config).updateListing("token", "SKU-1", { descriptionHtmlEn: "<p>new</p>" });
      expect(bodyOf(fetchMock.mock.calls[1]!).product.description).toBe("<p>new</p>");
      const offer = bodyOf(fetchMock.mock.calls[3]!);
      expect(offer.listingDescription).toBe("<p>new</p>");
      expect(offer.pricingSummary).toEqual(LIVE_OFFER.pricingSummary);
    });

    it("a quantity sent with other changes also moves the offer's own limit, which would otherwise hold the listing at the old number", async () => {
      const send = async (availableQuantity: number | undefined) => {
        const fetchMock = vi
          .fn()
          .mockResolvedValueOnce(jsonResponse(itemOnEbay))
          .mockResolvedValueOnce(jsonResponse({}))
          .mockResolvedValueOnce(jsonResponse({ offers: [{ ...LIVE_OFFER, availableQuantity }] }))
          .mockResolvedValueOnce(jsonResponse({}));
        vi.stubGlobal("fetch", fetchMock);
        await new EbayAdapter(config).updateListing("token", "SKU-1", { titleEn: "T", quantity: 3, priceUsd: 10 });
        return fetchMock.mock.calls[3];
      };
      expect(bodyOf((await send(1))!)).toMatchObject({ availableQuantity: 3, categoryId: "261988", listingDescription: "<p>old</p>" });
      expect(await send(3)).toBeUndefined();
      expect(await send(undefined)).toBeUndefined(); // no limit of its own: the item's quantity counts
    });

    it("putting the content back after a failed price change keeps the new quantity: the item may have just sold", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(itemOnEbay))
        .mockResolvedValueOnce(jsonResponse({}))
        .mockResolvedValueOnce(jsonResponse({ offers: [LIVE_OFFER] }))
        .mockResolvedValueOnce(jsonResponse({}, 500))
        .mockResolvedValueOnce(jsonResponse({}));
      vi.stubGlobal("fetch", fetchMock);
      await expect(new EbayAdapter(config).updateListing("token", "SKU-1", { titleEn: "New", quantity: 0, priceUsd: 12 })).rejects.toThrow(/rolled back/);
      expect(bodyOf(fetchMock.mock.calls[4]!)).toMatchObject({ product: { title: "T" }, availability: { shipToLocationAvailability: { quantity: 0 } } });
    });

    it("does not send the offer again when eBay already has this price and description", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(itemOnEbay))
        .mockResolvedValueOnce(jsonResponse({}))
        .mockResolvedValueOnce(jsonResponse({ offers: [LIVE_OFFER] }));
      vi.stubGlobal("fetch", fetchMock);
      await new EbayAdapter(config).updateListing("token", "SKU-1", { descriptionHtmlEn: "<p>old</p>", priceUsd: 10 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  it("reads whether a listing is still on eBay, concluding nothing from an unclear answer", async () => {
    const state = async (offers: unknown[] | 404) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(offers === 404 ? jsonResponse({ errors: [] }, 404) : jsonResponse({ offers })));
      return (await new EbayAdapter(config).getListingState("token", "SKU-1")).state;
    };
    const offer = (listingStatus?: string) => ({ offerId: "o", sku: "SKU-1", status: "PUBLISHED", listing: { listingId: "1", listingStatus } });
    expect(await state([offer("ACTIVE")])).toBe("live");
    expect(await state([offer("OUT_OF_STOCK")])).toBe("live");
    expect(await state([offer("ENDED")])).toBe("ended_by_seller");
    expect(await state([{ offerId: "o", sku: "SKU-1", status: "UNPUBLISHED" }])).toBe("ended_by_seller");
    expect(await state([offer("EBAY_ENDED")])).toBe("ended_by_ebay");
    expect(await state([offer("INACTIVE")])).toBe("unknown");
    const held = (listingStatus: string, listingOnHold: boolean) => ({ ...offer(listingStatus), listing: { listingId: "1", listingStatus, listingOnHold } });
    expect(await state([held("ACTIVE", true)])).toBe("on_hold");
    expect(await state([held("INACTIVE", true)])).toBe("on_hold");
    expect(await state([held("ACTIVE", false)])).toBe("live");
    expect(await state([held("EBAY_ENDED", true)])).toBe("ended_by_ebay");
    expect(await state([offer()])).toBe("unknown");
    expect(await state([offer("ENDED"), offer("ACTIVE")])).toBe("live");
    expect(await state([])).toBe("unknown");
    expect(await state(404)).toBe("unknown");
  });

  it("reads the price a buyer pays only when there is one clear dollar price", async () => {
    const price = async (...offers: unknown[]) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse({ offers })));
      return (await new EbayAdapter(config).getListingState("token", "SKU-1")).priceUsdCents;
    };
    const offer = (value: string, currency = "USD", over: object = {}) => ({ offerId: "o", sku: "SKU-1", status: "PUBLISHED", format: "FIXED_PRICE", listing: { listingId: "1", listingStatus: "ACTIVE" }, pricingSummary: { price: { value, currency } }, ...over });
    expect(await price(offer("40.1"))).toBe(4010);
    expect(await price(offer("40", "GBP"))).toBeNull();
    expect(await price(offer("40", "USD", { format: "AUCTION" }))).toBeNull();
    expect(await price(offer("x"))).toBeNull();
    expect(await price(offer("40", "USD", { pricingSummary: undefined }))).toBeNull();
    expect(await price(offer("40"), offer("50"))).toBeNull();
    // One that has ended, or was never published, sells nothing.
    expect(await price(offer("40", "USD", { listing: { listingStatus: "ENDED" } }), offer("50"))).toBe(5000);
    expect(await price(offer("40", "USD", { status: "UNPUBLISHED" }))).toBeNull();
    expect(await price()).toBeNull();
  });

  it("keeps the item fields this service does not manage: weight, condition note, brand, part number", async () => {
    const current = {
      sku: "SKU-1",
      locale: "en_US",
      groupIds: [],
      condition: "USED_GOOD",
      conditionDescription: "Light scratches on the back",
      packageWeightAndSize: { weight: { value: 200, unit: "GRAM" } },
      product: { title: "T", description: "<p>d</p>", imageUrls: ["https://img/1"], aspects: { Type: ["Ring"] }, brand: "Acme", mpn: "A-1" },
      availability: { shipToLocationAvailability: { quantity: 9, allocationByFormat: { fixedPrice: 9 } } },
    };
    const put = async (input: Parameters<EbayAdapter["updateListing"]>[2]) => {
      const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(current)).mockResolvedValueOnce(jsonResponse({}));
      vi.stubGlobal("fetch", fetchMock);
      await new EbayAdapter(config).updateListing("token", "SKU-1", input);
      return JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
    };
    expect(await put({ titleEn: "T" })).toEqual({
      availability: { shipToLocationAvailability: { quantity: 9 } },
      condition: "USED_GOOD",
      conditionDescription: "Light scratches on the back",
      packageWeightAndSize: { weight: { value: 200, unit: "GRAM" } },
      product: current.product,
    });
    // The note described the old condition.
    expect(await put({ condition: "NEW" })).not.toHaveProperty("conditionDescription");
  });

  it("rolls back the content PUT and throws EbayPartialUpdateRolledBackError when the price PUT fails after content already succeeded", async () => {
    // Item #3 of the second hardening round ("自動ロールバック"). updateListing() makes two
    // independent calls -- if the content PUT lands but the price PUT then fails, the live
    // listing would otherwise show a new title/condition next to a stale price. Confirm the
    // content half gets reverted to exactly what it was, rather than left inconsistent.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          sku: "SKU-1",
          condition: "USED_GOOD",
          product: { title: "Existing Title", description: "<p>existing</p>", imageUrls: [], aspects: { Type: ["Bracelet"] } },
          availability: { shipToLocationAvailability: { quantity: 9 } },
        }),
      ) // GET current
      .mockResolvedValueOnce(jsonResponse({})) // PUT inventory_item (content, succeeds)
      .mockResolvedValueOnce(jsonResponse({ offers: [{ offerId: "offer-1", sku: "SKU-1" }] })) // GET offer?sku=
      .mockResolvedValueOnce(jsonResponse({ errors: [{ message: "boom" }] }, 500)) // PUT offer (price, fails)
      .mockResolvedValueOnce(jsonResponse({})); // PUT inventory_item (rollback)
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);

    await expect(
      adapter.updateListing("token", "SKU-1", { titleEn: "New Title", priceUsd: 19.99 }),
    ).rejects.toThrow(/rolled back to its prior state/);

    expect(fetchMock).toHaveBeenCalledTimes(5);
    const rollbackCall = fetchMock.mock.calls[4] as [string, RequestInit];
    expect(rollbackCall[0]).toBe("https://api.example-ebay.test/sell/inventory/v1/inventory_item/SKU-1");
    expect(rollbackCall[1].method).toBe("PUT");
    const rollbackBody = JSON.parse(rollbackCall[1].body as string);
    // Reverted to the pre-update snapshot -- not the "New Title" the failed attempt tried to push.
    expect(rollbackBody.product.title).toBe("Existing Title");
    expect(rollbackBody.product.aspects).toEqual({ Type: ["Bracelet"] });
    expect(rollbackBody.condition).toBe("USED_GOOD");
  });

  it("does not roll back or wrap the error when only price changes and the price PUT fails", async () => {
    // No content PUT happened in this call at all, so there is nothing to roll back --
    // the original error should propagate unchanged.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ offers: [{ offerId: "offer-1", sku: "SKU-1" }] })) // GET offer?sku=
      .mockResolvedValueOnce(jsonResponse({ errors: [{ message: "boom" }] }, 500)); // PUT offer (price, fails)
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);

    await expect(adapter.updateListing("token", "SKU-1", { priceUsd: 19.99 })).rejects.toMatchObject({
      name: "EbayApiError",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2); // no third (rollback) call
  });

  it("updateListing makes no inventory_item call when nothing relevant changed", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await adapter.updateListing("token", "SKU-1", {});

    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("setInventory", () => {
    const API = "https://api.example-ebay.test/sell/inventory/v1";
    const offer = (offerId: string, over: object = {}) => ({ offerId, sku: "SKU-1", status: "PUBLISHED", format: "FIXED_PRICE", ...over });
    const item = {
      sku: "SKU-1",
      condition: "USED_GOOD",
      product: { title: "Existing Title", description: "<p>existing</p>", imageUrls: ["https://img.example/1.jpg"], aspects: { Type: ["Bracelet"] } },
      availability: { shipToLocationAvailability: { quantity: 9 } },
    };
    const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);
    /** Every request made while setting the quantity to 0, answered in turn. */
    const run = async (...answers: unknown[]) => {
      const fetchMock = vi.fn();
      for (const a of answers) fetchMock.mockResolvedValueOnce(a);
      vi.stubGlobal("fetch", fetchMock);
      const done = await new EbayAdapter(config).setInventory("token", "SKU-1", 0).then(
        () => null,
        (err: Error) => err,
      );
      return { done, calls: fetchMock.mock.calls };
    };

    it("changes the item and its live offers in one request, touching nothing else", async () => {
      const { done, calls } = await run(
        jsonResponse({ offers: [offer("o-1"), offer("o-draft", { status: "UNPUBLISHED" }), offer("o-auction", { format: "AUCTION" })] }),
        jsonResponse({ responses: [{ sku: "SKU-1", offerId: "o-1", statusCode: 200 }] }),
      );
      expect(done).toBeNull();
      expect(calls.map((c) => c[0])).toEqual([`${API}/offer?sku=SKU-1`, `${API}/bulk_update_price_quantity`]);
      expect(bodyOf(calls[1]!)).toEqual({
        requests: [{ sku: "SKU-1", shipToLocationAvailability: { quantity: 0 }, offers: [{ offerId: "o-1", availableQuantity: 0 }] }],
      });
    });

    it("changes only the item when it has no offer", async () => {
      const { done, calls } = await run(jsonResponse({ errors: [{ errorId: 25713 }] }, 404), jsonResponse({ responses: [{ sku: "SKU-1", statusCode: 200 }] }));
      expect(done).toBeNull();
      expect(bodyOf(calls[1]!)).toEqual({ requests: [{ sku: "SKU-1", shipToLocationAvailability: { quantity: 0 } }] });
    });

    it.each([
      ["inside an accepted request", jsonResponse({ responses: [{ sku: "SKU-1", statusCode: 400, errors: [{ message: "no" }] }] }, 207)],
      ["as a whole", jsonResponse({ errors: [{ message: "no" }] }, 400)],
    ])("still stops the sale through the item when eBay refuses the request %s", async (_name, refusal) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { done, calls } = await run(jsonResponse({ offers: [offer("o-1")] }), refusal, jsonResponse(item), jsonResponse({}));
      warn.mockRestore();
      expect(done).toBeNull();
      expect(calls[3]![0]).toBe(`${API}/inventory_item/SKU-1`);
      // eBay's Inventory API has no PATCH on inventory_item, and its PUT clears what is not sent.
      expect((calls[3]![1] as RequestInit).method).toBe("PUT");
      expect(bodyOf(calls[3]!)).toMatchObject({
        availability: { shipToLocationAvailability: { quantity: 0 } },
        condition: "USED_GOOD",
        product: item.product,
      });
    });

    it("reports a failure when eBay is down, so that the job is tried again", async () => {
      for (const answer of [jsonResponse({}, 500), jsonResponse({ responses: [{ sku: "SKU-1", statusCode: 500, errors: [{}] }] }, 207), jsonResponse({}, 401)]) {
        const { done, calls } = await run(jsonResponse({ offers: [offer("o-1")] }), answer);
        expect(done).toMatchObject({ name: "EbayApiError" });
        expect(calls).toHaveLength(2);
      }
    });

    it("is how updateListing sends a quantity on its own", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ offers: [offer("o-1")] })).mockResolvedValueOnce(jsonResponse({ responses: [] }));
      vi.stubGlobal("fetch", fetchMock);
      await new EbayAdapter(config).updateListing("token", "SKU-1", { quantity: 4, titleEn: undefined });
      expect(bodyOf(fetchMock.mock.calls[1]!).requests[0]).toMatchObject({ shipToLocationAvailability: { quantity: 4 }, offers: [{ offerId: "o-1", availableQuantity: 4 }] });
    });
  });

  it("listRecentSales captures the line item's USD total as salePriceUsdCents, and its lineItemId for later fulfillment", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        orders: [
          {
            orderId: "order-1",
            creationDate: "2026-08-01T00:00:00.000Z",
            lineItems: [{ lineItemId: "li-1", sku: "SKU-1", title: "Vintage Ring", quantity: 2, total: { value: "39.98", currency: "USD" } }],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const sales = await adapter.listRecentSales("token", new Date("2026-08-01T00:00:00Z"));

    expect(sales).toEqual([
      {
        channel: "ebay",
        externalProductId: "SKU-1",
        title: "Vintage Ring",
        externalOrderId: "order-1",
        externalLineItemId: "li-1",
        quantitySold: 2,
        occurredAt: new Date("2026-08-01T00:00:00.000Z"),
        salePriceUsdCents: 3998,
      },
    ]);
  });

  it("listRecentSales leaves out cancelled orders, not those where a cancellation was only asked for or refused", async () => {
    const order = (orderId: string, cancelStatus?: object) => ({ orderId, creationDate: "2026-08-01T00:00:00.000Z", cancelStatus, lineItems: [{ lineItemId: orderId, sku: "SKU-1", quantity: 1 }] });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        jsonResponse({
          orders: [
            order("cancelled", { cancelState: "CANCELED", cancelledDate: "2026-08-01T01:00:00.000Z" }),
            order("asked", { cancelState: "IN_PROGRESS", cancelRequests: [] }),
            order("normal", { cancelState: "NONE_REQUESTED" }),
            order("silent"),
          ],
        }),
      ),
    );
    const sales = await new EbayAdapter(config).listRecentSales("token", new Date("2026-08-01T00:00:00Z"));
    expect(sales.map((s) => s.externalOrderId)).toEqual(["asked", "normal", "silent"]);
  });

  it("listRecentSales reads the dollars of a sale eBay converted to the seller's currency, and never another currency as dollars", async () => {
    const price = async (total: object) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse({ orders: [{ orderId: "o", creationDate: "2026-08-01T00:00:00.000Z", lineItems: [{ lineItemId: "li", sku: "S", quantity: 1, total }] }] })));
      return (await new EbayAdapter(config).listRecentSales("token", new Date()))[0]!.salePriceUsdCents;
    };
    expect(await price({ value: "14850", currency: "JPY", convertedFromValue: "99.00", convertedFromCurrency: "USD" })).toBe(9900);
    expect(await price({ value: "14850", currency: "JPY", convertedFromValue: "75.00", convertedFromCurrency: "GBP" })).toBeUndefined();
    expect(await price({ value: "14850", currency: "JPY" })).toBeUndefined();
    expect(await price({ value: "n/a", currency: "USD" })).toBeUndefined();
  });

  it("listRecentSales leaves salePriceUsdCents undefined for a non-USD line item, rather than misreporting it", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        orders: [
          {
            orderId: "order-1",
            creationDate: "2026-08-01T00:00:00.000Z",
            lineItems: [{ sku: "SKU-1", quantity: 1, total: { value: "50.00", currency: "GBP" } }],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const sales = await adapter.listRecentSales("token", new Date());

    expect(sales[0]?.salePriceUsdCents).toBeUndefined();
  });

  it("listRecentSales leaves salePriceUsdCents undefined when the line item has no total at all", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        orders: [{ orderId: "order-1", creationDate: "2026-08-01T00:00:00.000Z", lineItems: [{ sku: "SKU-1", quantity: 1 }] }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const sales = await adapter.listRecentSales("token", new Date());

    expect(sales[0]?.salePriceUsdCents).toBeUndefined();
  });

  it("listRecentSales follows Fulfillment offset pagination until all orders are collected", async () => {
    const makeOrder = (n: number) => ({
      orderId: `order-${n}`,
      creationDate: "2026-08-01T00:00:00.000Z",
      lineItems: [{ sku: `SKU-${n}`, quantity: 1, total: { value: "10.00", currency: "USD" } }],
    });
    const first = Array.from({ length: 200 }, (_, i) => makeOrder(i + 1));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ orders: first, total: 201, limit: 200, offset: 0, next: "next-page" }))
      .mockResolvedValueOnce(jsonResponse({ orders: [makeOrder(201)], total: 201, limit: 200, offset: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const sales = await adapter.listRecentSales("token", new Date("2026-08-01T00:00:00Z"));

    expect(sales).toHaveLength(201);
    expect(sales[0]?.externalOrderId).toBe("order-1");
    expect(sales[200]?.externalOrderId).toBe("order-201");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("limit=200&offset=0");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("limit=200&offset=200");
  });

  it("listRecentSales handles three pages and a short final page", async () => {
    const makeOrder = (n: number) => ({
      orderId: `order-${n}`,
      creationDate: "2026-08-01T00:00:00.000Z",
      lineItems: [{ sku: `SKU-${n}`, quantity: 1 }],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ orders: Array.from({ length: 200 }, (_, i) => makeOrder(i + 1)), total: 401, limit: 200, offset: 0, next: "p2" }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ orders: Array.from({ length: 200 }, (_, i) => makeOrder(i + 201)), total: 401, limit: 200, offset: 200, next: "p3" }),
      )
      .mockResolvedValueOnce(jsonResponse({ orders: [makeOrder(401)], total: 401, limit: 200, offset: 400 }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const sales = await adapter.listRecentSales("token", new Date("2026-08-01T00:00:00Z"));

    expect(sales).toHaveLength(401);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("listRecentSales de-duplicates an order repeated across adjacent pages", async () => {
    const makeOrder = (n: number) => ({
      orderId: `order-${n}`,
      creationDate: "2026-08-01T00:00:00.000Z",
      lineItems: [{ sku: `SKU-${n}`, quantity: 1 }],
    });
    const first = Array.from({ length: 200 }, (_, i) => makeOrder(i + 1));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ orders: first, total: 201, limit: 200, offset: 0, next: "p2" }))
      .mockResolvedValueOnce(jsonResponse({ orders: [makeOrder(200), makeOrder(201)], total: 201, limit: 200, offset: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    const sales = await adapter.listRecentSales("token", new Date("2026-08-01T00:00:00Z"));

    expect(sales.filter((sale) => sale.externalOrderId === "order-200")).toHaveLength(1);
    expect(sales).toHaveLength(201);
  });

  it("listRecentSales surfaces a later-page API failure instead of returning an incomplete sale set", async () => {
    const makeOrder = (n: number) => ({
      orderId: `order-${n}`,
      creationDate: "2026-08-01T00:00:00.000Z",
      lineItems: [{ sku: `SKU-${n}`, quantity: 1 }],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ orders: Array.from({ length: 200 }, (_, i) => makeOrder(i + 1)), total: 201, limit: 200, offset: 0, next: "p2" }),
      )
      // Each real fetch attempt returns a fresh Response object. Reusing one Response
      // instance here would make its body unusable after the retry helper discards the
      // first 503 response body.
      .mockImplementation(async () => new Response("temporary failure", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await expect(adapter.listRecentSales("token", new Date("2026-08-01T00:00:00Z"))).rejects.toThrow("eBay API error 503");
  });

  it("listRecentSales fails closed when pagination exceeds its safety guard", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ orders: [], total: 20_001, limit: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const adapter = new EbayAdapter(config);
    await expect(adapter.listRecentSales("token", new Date("2026-08-01T00:00:00Z"))).rejects.toThrow(
      "pagination exceeded safety limit",
    );
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

  describe("refreshToken", () => {
    it("preserves the original refresh token when eBay's refresh response omits one (eBay's real, documented behavior)", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        jsonResponse({ access_token: "new-access-token", expires_in: 7200 }), // no refresh_token field
      );
      vi.stubGlobal("fetch", fetchMock);

      const adapter = new EbayAdapter(config);
      const result = await adapter.refreshToken("original-refresh-token");

      expect(result.accessToken).toBe("new-access-token");
      expect(result.refreshToken).toBe("original-refresh-token");
    });

    it("uses eBay's returned refresh token if one is ever actually included", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        jsonResponse({ access_token: "new-access-token", refresh_token: "rotated-refresh-token", expires_in: 7200 }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const adapter = new EbayAdapter(config);
      const result = await adapter.refreshToken("original-refresh-token");

      expect(result.refreshToken).toBe("rotated-refresh-token");
    });
  });

  describe("EbayApiError's parsed detail", () => {
    it("extracts the human-readable message and actionable URL from a SELLING_PRIVILEGE_REQUIRED response (confirmed live shape)", async () => {
      const sellingPrivilegeBody = {
        errors: [
          {
            errorId: 25002,
            domain: "API_INVENTORY",
            subdomain: "Selling",
            category: "Request",
            message: "A user error has occurred. Before you can list this item we need some additional information to create a seller's account.",
            parameters: [
              { name: "0", value: "You need to create a seller's account." },
              { name: "1", value: "Before you can list this item we need some additional information to create a seller's account." },
              { name: "2", value: "1013" },
              { name: "3", value: "https://ebaypayonboardingweb.ebay.com/seller-reg?client=THIRD_PARTY_API" },
              { name: "4", value: "SELLING_PRIVILEGE_REQUIRED" },
            ],
          },
        ],
      };
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({}))
        .mockResolvedValueOnce(jsonResponse({ offers: [] }))
        .mockResolvedValueOnce(jsonResponse({ offerId: "offer-1" }))
        .mockResolvedValueOnce(jsonResponse(sellingPrivilegeBody, 400));
      vi.stubGlobal("fetch", fetchMock);

      const adapter = new EbayAdapter(config);
      const promise = adapter.createListing("token", {
        productId: "p1",
        sku: "SKU-1",
        titleEn: "Vintage Jacket",
        descriptionHtmlEn: "<p>desc</p>",
        priceUsd: 49.99,
        quantity: 2,
        images: [],
        categoryId: "12345",
        itemSpecifics: {},
        condition: "NEW",
      });

      await expect(promise).rejects.toBeInstanceOf(EbayApiError);
      try {
        await promise;
        expect.unreachable();
      } catch (err) {
        const error = err as EbayApiError;
        expect(error.userMessage).toBe(
          "A user error has occurred. Before you can list this item we need some additional information to create a seller's account.",
        );
        expect(error.actionUrl).toBe("https://ebaypayonboardingweb.ebay.com/seller-reg?client=THIRD_PARTY_API");
      }
    });

    it("takes what 25019 really means from its parameters, not the words it always comes with", () => {
      const general = "Cannot revise listing. The title and/or description may contain improper words, or the listing or seller may be in violation of eBay policy.";
      const said = (...values: string[]) =>
        new EbayApiError(400, JSON.stringify({ errors: [{ errorId: 25019, message: general, parameters: values.map((value, i) => ({ name: String(i), value })) }] }));
      const link = "https://www.payoneer.com/solutions/marketplaces-networks/ebay-payout/";
      const real = said(
        `<p>eBay has partnered with Payoneer to deliver payouts to you.</p><p><a href=${link}>Other</a></p>`,
        "eBay has partnered with Payoneer to deliver payouts to you. Payoneer will contact you to verify your status. {URL0} | {URL1}| {URL2} After you confirm your account is ready, come back to eBay.",
        "SRM_ROW_Payoneer_KYC_failure_block",
        "1192182",
        link,
        "Australia",
      );
      expect(real.userMessage).toBe(
        "eBay has partnered with Payoneer to deliver payouts to you. Payoneer will contact you to verify your status. After you confirm your account is ready, come back to eBay.",
      );
      expect(real.actionUrl).toBe(link);
      // Nothing but codes, names and links: eBay's general words are all there is.
      expect(said("SRM_ROW_block", "1192182", link, "United Kingdom").userMessage).toBe(general);
      expect(said().userMessage).toBe(general);
      // Other errors say it in the message itself; a sentence among their parameters is not it.
      const other = new EbayApiError(400, JSON.stringify({ errors: [{ errorId: 25002, message: "A user error has occurred.", parameters: [{ value: "one two three four five six" }] }] }));
      expect(other.userMessage).toBe("A user error has occurred.");
    });

    it("leaves userMessage/actionUrl undefined for a body that isn't eBay's error JSON shape", () => {
      const error = new EbayApiError(500, "Internal Server Error");
      expect(error.userMessage).toBeUndefined();
      expect(error.actionUrl).toBeUndefined();
    });
  });
  describe("getListingSnapshot", () => {
    function byUrl(routes: Record<string, ReturnType<typeof jsonResponse>>) {
      return vi.fn(async (url: string, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET"); // read-only: never writes to eBay
        const hit = Object.entries(routes).find(([k]) => url.includes(k));
        return hit ? hit[1] : jsonResponse({ errors: [{ errorId: 25713 }] }, 404);
      });
    }

    it("returns the public page and eBay's own photos for a published SKU", async () => {
      vi.stubGlobal(
        "fetch",
        byUrl({
          "/offer?sku=base-1": jsonResponse({ offers: [{ offerId: "o1", sku: "base-1", status: "PUBLISHED", listing: { listingId: "1234567890" }, pricingSummary: { price: { value: "88.50", currency: "USD" } } }] }),
          "/inventory_item/base-1": jsonResponse({ sku: "base-1", product: { title: "t", description: "d", imageUrls: ["https://a/1.jpg", "https://a/2.jpg"] } }),
        }),
      );
      const snap = await new EbayAdapter(config).getListingSnapshot("token", "base-1");
      expect(snap).toEqual({
        listingId: "1234567890",
        pageUrl: "https://www.ebay.com/itm/1234567890",
        offerStatus: "PUBLISHED",
        imageUrls: ["https://a/1.jpg", "https://a/2.jpg"],
        price: { cents: 8850, currency: "USD" },
      });
    });

    it("links to the sandbox site when the adapter talks to Sandbox", async () => {
      vi.stubGlobal(
        "fetch",
        byUrl({ "/offer?sku=s": jsonResponse({ offers: [{ offerId: "o", sku: "s", status: "PUBLISHED", listing: { listingId: "11" } }] }) }),
      );
      const snap = await new EbayAdapter({ ...config, apiBaseUrl: "https://api.sandbox.ebay.com" }).getListingSnapshot("token", "s");
      expect(snap.pageUrl).toBe("https://sandbox.ebay.com/itm/11");
      expect(snap.imageUrls).toEqual([]); // inventory_item 404 = no photos, not an error
    });

    it("has no page while the offer is unpublished, and treats a missing offer as none", async () => {
      vi.stubGlobal("fetch", byUrl({ "/offer?sku=u": jsonResponse({ offers: [{ offerId: "o", sku: "u", status: "UNPUBLISHED" }] }) }));
      const unpublished = await new EbayAdapter(config).getListingSnapshot("token", "u");
      expect(unpublished).toMatchObject({ listingId: null, pageUrl: null, offerStatus: "UNPUBLISHED" });

      vi.stubGlobal("fetch", byUrl({}));
      const none = await new EbayAdapter(config).getListingSnapshot("token", "gone");
      expect(none).toEqual({ listingId: null, pageUrl: null, offerStatus: null, imageUrls: [], price: null });
    });

    it("still throws on a real eBay error (e.g. an expired token)", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ errors: [{ errorId: 1001 }] }, 401)));
      await expect(new EbayAdapter(config).getListingSnapshot("token", "x")).rejects.toBeInstanceOf(EbayApiError);
    });
  });
});

describe("EbayAdapter.getOrderCancelStates", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("asks for up to 50 orders by id and reads cancelledDate and cancelState", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        orders: [
          {
            orderId: "o-1",
            creationDate: "x",
            lineItems: [
              { lineItemId: "l-1", quantity: 1, lineItemFulfillmentStatus: "FULFILLED" },
              { lineItemId: "l-2", quantity: 1, lineItemFulfillmentStatus: "NOT_STARTED" },
              // eBay says FULFILLED as soon as one of the three is sent.
              { lineItemId: "l-3", quantity: 3, lineItemFulfillmentStatus: "FULFILLED" },
              { lineItemId: "l-4", quantity: 1, lineItemFulfillmentStatus: "IN_PROGRESS" },
            ],
            cancelStatus: { cancelState: "NONE_REQUESTED", cancelRequests: [] } },
          { orderId: "o-2", creationDate: "x", lineItems: [], cancelStatus: { cancelState: "IN_PROGRESS", cancelRequests: [] } },
          { orderId: "o-3", creationDate: "x", lineItems: [], cancelStatus: { cancelState: "CANCELED", cancelledDate: "2026-12-23T01:00:00.000Z", cancelRequests: [] } },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const states = await new EbayAdapter(config).getOrderCancelStates("tok", ["o-1", "o-2", "o-3"]);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-ebay.test/sell/fulfillment/v1/order?orderIds=o-1,o-2,o-3");
    expect(Object.fromEntries(states)).toEqual({
      "o-1": { cancelled: false, requested: false, shippedItemIds: ["l-1"] },
      "o-2": { cancelled: false, requested: true, shippedItemIds: [] },
      "o-3": { cancelled: true, requested: false, shippedItemIds: [] },
    });
    await expect(new EbayAdapter(config).getOrderCancelStates("tok", Array.from({ length: 51 }, (_, i) => `o${i}`))).rejects.toThrow("at most 50");
    expect((await new EbayAdapter(config).getOrderCancelStates("tok", [])).size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("the fees eBay takes off an order", () => {
  beforeEach(() => vi.unstubAllGlobals());
  const usd = (value: string) => ({ value, currency: "USD" });
  const fees = async (order: Record<string, unknown>) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ orders: [{ orderId: "o-1", creationDate: "x", ...order }] })));
    return (await new EbayAdapter(config).getOrderCancelStates("tok", ["o-1"])).get("o-1")!.feeUsdCentsByItem;
  };
  const item = (lineItemId: string, total?: unknown) => ({ lineItemId, quantity: 1, total });

  it("belong whole to the only item, and are shared by price among several, to the last cent", async () => {
    expect(await fees({ totalMarketplaceFee: usd("13.45"), lineItems: [item("a")] })).toEqual({ a: 1345 });
    expect(await fees({ totalMarketplaceFee: usd("10.00"), lineItems: [item("a", usd("30")), item("b", usd("30")), item("c", usd("30"))] })).toEqual({ a: 333, b: 334, c: 333 });
    expect(await fees({ totalMarketplaceFee: usd("10.00"), lineItems: [item("a", usd("90")), item("b", usd("10"))] })).toEqual({ a: 900, b: 100 });
  });

  it("are read in dollars where eBay converted them for the seller", async () => {
    expect(await fees({ totalMarketplaceFee: { value: "2000", currency: "JPY", convertedFromValue: "13.45", convertedFromCurrency: "USD" }, lineItems: [item("a")] })).toEqual({ a: 1345 });
  });

  it("stay unknown, never 0, when eBay does not say or they cannot be shared out", async () => {
    for (const totalMarketplaceFee of [undefined, usd("0.0"), usd(""), usd("x"), { value: "2000", currency: "JPY" }]) {
      expect(await fees({ totalMarketplaceFee, lineItems: [item("a")] }), JSON.stringify(totalMarketplaceFee)).toBeUndefined();
    }
    expect(await fees({ totalMarketplaceFee: usd("10"), lineItems: [item("a", usd("30")), item("b")] })).toBeUndefined();
    expect(await fees({ totalMarketplaceFee: usd("10"), lineItems: [item("a", usd("0")), item("b", usd("0"))] })).toBeUndefined();
    expect(await fees({ totalMarketplaceFee: usd("10"), lineItems: [] })).toBeUndefined();
  });
});

describe("the money given back on an order", () => {
  beforeEach(() => vi.unstubAllGlobals());
  const usd = (value: string) => ({ value, currency: "USD" });
  const back = async (order: Record<string, unknown>) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ orders: [{ orderId: "o-1", creationDate: "x", ...order }] })));
    return (await new EbayAdapter(config).getOrderCancelStates("tok", ["o-1"])).get("o-1")!.refundUsdCentsByItem;
  };
  const item = (lineItemId: string, total: string, refunds?: unknown[]) => ({ lineItemId, quantity: 1, total: usd(total), refunds });
  const refund = (value: string, over: object = {}) => ({ amount: usd(value), refundDate: "2026-12-20T00:00:00.000Z", ...over });
  const order = (...refunds: unknown[]) => ({ paymentSummary: { refunds } });

  it("is read from the order or from its items, all refunds together", async () => {
    expect(await back({ lineItems: [item("a", "50")], ...order(refund("20.5"), refund("5")) })).toEqual({ a: 2550 });
    expect(await back({ lineItems: [item("a", "50", [refund("20")]), item("b", "50", [])] })).toEqual({ a: 2000 });
  });

  it("counts a refund eBay lists in both places once", async () => {
    expect(await back({ lineItems: [item("a", "50", [refund("20", { refundId: "r1" })])], ...order(refund("20", { refundId: "r1" }), refund("5", { refundId: "r2" })) })).toEqual({ a: 2500 });
    expect(await back({ lineItems: [item("a", "50", [refund("20")])], ...order(refund("20")) })).toBeUndefined();
  });

  it("shares one for the whole order by price, and gives up when it cannot", async () => {
    expect(await back({ lineItems: [item("a", "90"), item("b", "10")], ...order(refund("10")) })).toEqual({ a: 900, b: 100 });
    expect(await back({ lineItems: [item("a", "0"), item("b", "0")], ...order(refund("10")) })).toBeUndefined();
  });

  it("is nothing while a refund is only under way, failed, not in dollars, or was never made", async () => {
    for (const r of [refund("10", { refundDate: undefined }), refund("10", { refundStatus: "PENDING" }), refund("10", { refundStatus: "FAILED" }), refund("x"), { ...refund("1"), amount: { value: "10", currency: "GBP" } }]) {
      expect(await back({ lineItems: [item("a", "50")], ...order(r) }), JSON.stringify(r)).toBeUndefined();
    }
    expect(await back({ lineItems: [item("a", "50", [refund("20", { refundId: "r1" })])], ...order(refund("20", { refundId: "r1", refundStatus: "FAILED" })) })).toBeUndefined();
    expect(await back({ lineItems: [item("a", "50", [])], ...order() })).toBeUndefined();
    expect(await back({ lineItems: [item("a", "50")] })).toBeUndefined();
  });
});

describe("EbayAdapter.getOrderShipTo", () => {
  beforeEach(() => vi.unstubAllGlobals());
  const read = async (order: unknown) => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(order));
    vi.stubGlobal("fetch", fetchMock);
    const shipTo = await new EbayAdapter(config).getOrderShipTo("tok", "12-345/6");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example-ebay.test/sell/fulfillment/v1/order/12-345%2F6");
    return shipTo;
  };
  const contactAddress = { addressLine1: "1 Main St", city: "Austin", stateOrProvince: "TX", postalCode: "78701", countryCode: "US" };

  it("reads the buyer's address", async () => {
    const shipTo = await read({
      orderPaymentStatus: "PAID",
      cancelStatus: { cancelState: "NONE_REQUESTED", cancelRequests: [] },
      fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: "Pat Doe", primaryPhone: { phoneNumber: "5125550100" }, contactAddress } } }],
    });
    expect(shipTo).toEqual({
      address: { name: "Pat Doe", company: null, line1: "1 Main St", line2: null, city: "Austin", stateOrProvince: "TX", postalCode: "78701", countryCode: "US", phone: "5125550100" },
      viaEbayPartner: false,
      referenceId: null,
      cancelled: false,
      cancelRequested: false,
      unpaid: false,
    });
  });

  it("gives the partner's address and reference, never the final destination, for eBay's shipping programs", async () => {
    const shipTo = await read({
      fulfillmentStartInstructions: [
        {
          ebaySupportedFulfillment: true,
          finalDestinationAddress: { addressLine1: "BUYER HOME", countryCode: "FR" },
          shippingStep: { shipToReferenceId: "Reference #123", shipTo: { fullName: "Pat Doe", companyName: "Partner", contactAddress } },
        },
      ],
    });
    expect(shipTo).toMatchObject({ viaEbayPartner: true, referenceId: "Reference #123", address: { company: "Partner", line1: "1 Main St" } });
    expect(JSON.stringify(shipTo)).not.toContain("BUYER HOME");
  });

  it("says there is no address when the street is gone, and reports cancelled and unpaid orders", async () => {
    expect(
      await read({ orderPaymentStatus: "PENDING", cancelStatus: { cancelState: "IN_PROGRESS" }, fulfillmentStartInstructions: [{ shippingStep: { shipTo: { contactAddress: { countryCode: "US" } } } }] }),
    ).toMatchObject({ address: null, cancelled: false, cancelRequested: true, unpaid: true });
    expect(await read({ cancelStatus: { cancelState: "CANCELED", cancelledDate: "2026-12-26T00:00:00.000Z" } })).toMatchObject({ address: null, cancelled: true, cancelRequested: false });
  });
});

describe("EbayAdapter.getOrdersToShip", () => {
  beforeEach(() => vi.unstubAllGlobals());
  const line = (shipByDate: string | undefined, lineItemFulfillmentStatus = "NOT_STARTED") => ({ lineItemFulfillmentStatus, lineItemFulfillmentInstructions: { shipByDate } });

  it("reads every order in one call, with the earliest day among what is still to be sent", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        orders: [
          {
            orderId: "12-1",
            fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: "Pat Doe", contactAddress: { addressLine1: "1 Main St" } } } }],
            lineItems: [line("2026-12-20T07:59:59.000Z", "FULFILLED"), line("2026-12-31T07:59:59.000Z"), line("2026-12-30T07:59:59.000Z")],
          },
          { orderId: "12-2", cancelStatus: { cancelState: "IN_PROGRESS" }, lineItems: [line(undefined), line("soon")] },
          { orderId: "12-3" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new EbayAdapter(config);
    const out = await adapter.getOrdersToShip("tok", ["12-1", "12-2", "12-3", "12-4"]);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["https://api.example-ebay.test/sell/fulfillment/v1/order?orderIds=12-1,12-2,12-3,12-4"]);
    expect(out.get("12-1")).toMatchObject({ shipBy: "2026-12-30T07:59:59.000Z", address: { name: "Pat Doe", line1: "1 Main St" }, cancelRequested: false });
    expect(out.get("12-2")).toMatchObject({ shipBy: null, address: null, cancelRequested: true });
    expect(out.get("12-3")).toMatchObject({ shipBy: null });
    expect(out.has("12-4")).toBe(false);
    expect((await adapter.getOrdersToShip("tok", [])).size).toBe(0);
    await expect(adapter.getOrdersToShip("tok", Array.from({ length: 51 }, String))).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("EbayAdapter.listBusinessPolicies", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("reads the seller's own three kinds of policies for the marketplace, read only", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/fulfillment_policy"))
        return jsonResponse({
          total: 1,
          fulfillmentPolicies: [
            {
              fulfillmentPolicyId: "f1",
              name: "Japan Post EMS",
              handlingTime: { value: 3, unit: "DAY" },
              shippingOptions: [
                { optionType: "INTERNATIONAL", shippingServices: [{ shippingServiceCode: "JP_EMS", shippingCost: { value: "25.00", currency: "USD" } }] },
                { optionType: "DOMESTIC", shippingServices: [{ shippingServiceCode: "JP_Post", freeShipping: true }] },
              ],
            },
          ],
        });
      if (url.includes("/payment_policy")) return jsonResponse({ paymentPolicies: [{ paymentPolicyId: "p1", name: "Pay now", immediatePay: true }] });
      return jsonResponse({
        returnPolicies: [
          { returnPolicyId: "r1", name: "30 days", returnsAccepted: true, returnPeriod: { value: 30, unit: "DAY" }, returnShippingCostPayer: "BUYER" },
          { returnPolicyId: "r2", name: "No returns", returnsAccepted: false },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const out = await new EbayAdapter(config).listBusinessPolicies("tok");
    expect(fetchMock.mock.calls.map((c) => c[0]).sort()).toEqual([
      "https://api.example-ebay.test/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_US",
      "https://api.example-ebay.test/sell/account/v1/payment_policy?marketplace_id=EBAY_US",
      "https://api.example-ebay.test/sell/account/v1/return_policy?marketplace_id=EBAY_US",
    ]);
    for (const call of fetchMock.mock.calls) expect((call as unknown as [string, RequestInit])[1]?.method ?? "GET").toBe("GET");
    expect(out).toEqual({
      fulfillment: [
        {
          id: "f1",
          name: "Japan Post EMS",
          handlingDays: 3,
          services: [
            { international: true, service: "JP_EMS", free: false, cost: { value: "25.00", currency: "USD" } },
            { international: false, service: "JP_Post", free: true, cost: null },
          ],
        },
      ],
      payment: [{ id: "p1", name: "Pay now", immediatePay: true }],
      return: [
        { id: "r1", name: "30 days", accepted: true, periodDays: 30, buyerPaysReturn: true },
        { id: "r2", name: "No returns", accepted: false, periodDays: null, buyerPaysReturn: false },
      ],
    });
  });

  it("reads one shipping setting's ways of sending by its id", async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      jsonResponse({ shippingOptions: [{ optionType: "DOMESTIC", shippingServices: [{ shippingServiceCode: "A", shippingCost: { value: "15.0", currency: "USD" } }] }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await new EbayAdapter(config).getShippingServices("tok", "f/1")).toEqual([{ international: false, service: "A", free: false, cost: { value: "15.0", currency: "USD" } }]);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["https://api.example-ebay.test/sell/account/v1/fulfillment_policy/f%2F1"]);
  });

  it("gives empty lists when the seller has none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ total: 0 })));
    expect(await new EbayAdapter(config).listBusinessPolicies("tok")).toEqual({ fulfillment: [], payment: [], return: [] });
  });
});

describe("EbayAdapter.searchActiveListings", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("searches active fixed-price listings with the app token and keeps price, cheapest shipping and country", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({
        total: 812,
        itemSummaries: [
          {
            itemId: "v1|111|0",
            legacyItemId: "111",
            title: "Silver Bangle",
            price: { value: "45.50", currency: "USD" },
            shippingOptions: [{ shippingCost: { value: "20.00", currency: "USD" } }, { shippingCost: { value: "12.00", currency: "USD" } }],
            condition: "Pre-owned",
            itemWebUrl: "https://www.ebay.com/itm/111",
            image: { imageUrl: "https://i.ebayimg.com/1.jpg" },
            itemLocation: { country: "JP" },
          },
          { itemId: "v1|222|0", title: "No price" },
          { itemId: "v1|333|0", title: "Bangle", price: { value: "30", currency: "USD" } },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const out = await new EbayAdapter(config).searchActiveListings("app", { q: "silver bangle", categoryId: "261988", limit: 50 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://api.example-ebay.test/buy/browse/v1/item_summary/search?q=silver+bangle&limit=50&filter=buyingOptions%3A%7BFIXED_PRICE%7D&category_ids=261988",
    );
    expect(init?.method ?? "GET").toBe("GET");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer app");
    expect(out).toEqual({
      total: 812,
      listings: [
        {
          itemId: "111",
          title: "Silver Bangle",
          priceCents: 4550,
          currency: "USD",
          shippingCents: 1200,
          condition: "Pre-owned",
          url: "https://www.ebay.com/itm/111",
          imageUrl: "https://i.ebayimg.com/1.jpg",
          country: "JP",
        },
        { itemId: "v1|333|0", title: "Bangle", priceCents: 3000, currency: "USD", shippingCents: null, condition: null, url: null, imageUrl: null, country: null },
      ],
    });
  });
});

describe("EbayAdapter offers to interested buyers", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("looks through every page for the listing, reading only", async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      url.includes("offset=0") ? jsonResponse({ eligibleItems: [{ listingId: "1" }], next: "more" }) : jsonResponse({ eligibleItems: [{ listingId: "2" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new EbayAdapter(config);
    expect(await adapter.hasInterestedBuyers("tok", "2")).toBe(true);
    expect(await adapter.hasInterestedBuyers("tok", "3")).toBe(false);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example-ebay.test/sell/negotiation/v1/find_eligible_items?limit=200&offset=0");
    expect(init?.method ?? "GET").toBe("GET");
    expect((init?.headers as Record<string, string>)["X-EBAY-C-MARKETPLACE-ID"]).toBe("EBAY_US");
  });

  it("treats eBay's 204 as nobody interested", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    expect(await new EbayAdapter(config).hasInterestedBuyers("tok", "1")).toBe(false);
  });

  it("sends one listing's exact price for 2 days, once, without counter-offers", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ offers: [{ offerId: "a" }, { offerId: "b" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await new EbayAdapter(config).sendOfferToInterestedBuyers("tok", { listingId: "1", priceCents: 7965, currency: "USD", message: "Hi" });
    expect(out).toEqual({ offers: 2 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example-ebay.test/sell/negotiation/v1/send_offer_to_interested_buyers");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init!.body as string)).toEqual({
      allowCounterOffer: false,
      message: "Hi",
      offerDuration: { unit: "DAY", value: 2 },
      offeredItems: [{ listingId: "1", quantity: 1, price: { value: "79.65", currency: "USD" } }],
    });

    const failing = vi.fn(async () => jsonResponse({ errors: [{ errorId: 150000 }] }, 500));
    vi.stubGlobal("fetch", failing);
    await expect(new EbayAdapter(config).sendOfferToInterestedBuyers("tok", { listingId: "1", priceCents: 1, currency: "USD", message: "" })).rejects.toBeInstanceOf(EbayApiError);
    expect(failing).toHaveBeenCalledTimes(1);
  });
});
