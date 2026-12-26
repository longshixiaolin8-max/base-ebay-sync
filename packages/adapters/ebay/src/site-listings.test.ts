import { afterEach, describe, expect, it, vi } from "vitest";
import { EbayAdapter, EbayApiError } from "./client.js";

const adapter = new EbayAdapter({ clientId: "id", clientSecret: "secret", ruName: "ru", merchantLocationKey: "loc" });
const answer = (xml: string, ok = true, status = 200) => {
  const fetchMock = vi.fn().mockResolvedValue({ ok, status, text: async () => xml });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};
afterEach(() => vi.unstubAllGlobals());

// Shaped like the ActiveList sample in eBay's GetMyeBaySelling reference.
const XML = `<?xml version="1.0"?><GetMyeBaySellingResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>
<ActiveList><ItemArray>
<Item><ItemID>110000000001</ItemID><ListingType>FixedPriceItem</ListingType><PictureDetails><GalleryURL>http://i.ebayimg.com/a.jpg</GalleryURL></PictureDetails>
<Quantity>3</Quantity><SellingStatus><ConvertedCurrentPrice currencyID="JPY">9000.0</ConvertedCurrentPrice><CurrentPrice currencyID="USD">59.99</CurrentPrice></SellingStatus>
<Title>Silver &amp; Black &quot;Bead&quot; Bracelet &#x2764;</Title><SKU>my-1</SKU><QuantityAvailable>2</QuantityAvailable></Item>
<Item><ItemID>110000000002</ItemID><Title>Old Coin</Title></Item>
</ItemArray><PaginationResult><TotalNumberOfPages>2</TotalNumberOfPages><TotalNumberOfEntries>201</TotalNumberOfEntries></PaginationResult></ActiveList>
</GetMyeBaySellingResponse>`;

describe("listActiveSiteListings", () => {
  it("reads the listings made on eBay's own site", async () => {
    const fetchMock = answer(XML);
    const r = await adapter.listActiveSiteListings("tok", 2);
    expect(r).toEqual({
      total: 201,
      pages: 2,
      listings: [
        { itemId: "110000000001", title: 'Silver & Black "Bead" Bracelet ❤', sku: "my-1", price: { cents: 5999, currency: "USD" }, quantityAvailable: 2, imageUrl: "https://i.ebayimg.com/a.jpg", pageUrl: "https://www.ebay.com/itm/110000000001" },
        { itemId: "110000000002", title: "Old Coin", sku: null, price: null, quantityAvailable: null, imageUrl: null, pageUrl: "https://www.ebay.com/itm/110000000002" },
      ],
    });
    const [url, init] = fetchMock.mock.calls[0]! as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe("https://api.ebay.com/ws/api.dll");
    expect(init.headers).toMatchObject({ "X-EBAY-API-CALL-NAME": "GetMyeBaySelling", "X-EBAY-API-IAF-TOKEN": "tok" });
    expect(init.body).toContain("<PageNumber>2</PageNumber>");
  });

  it("answers none when eBay leaves the list out, which it does for a shop with no live listing", async () => {
    answer("<GetMyeBaySellingResponse><Ack>Success</Ack></GetMyeBaySellingResponse>");
    expect(await adapter.listActiveSiteListings("tok")).toEqual({ listings: [], total: 0, pages: 0 });
  });

  it("never takes a refusal or an unreadable answer for an empty shop", async () => {
    for (const xml of ["<R><Ack>Failure</Ack><Errors/></R>", "<html>maintenance</html>", ""]) {
      answer(xml);
      await expect(adapter.listActiveSiteListings("tok")).rejects.toBeInstanceOf(EbayApiError);
    }
  });
});
