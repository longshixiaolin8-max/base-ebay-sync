import { describe, expect, it, vi } from "vitest";

let signedIn: { access_token: string } | null = null;
vi.mock("./supabase-client", () => ({ getApiBaseUrl: () => "", getCurrentSession: async () => signedIn }));
// channel-meta pulls in React icon components via the "@/" alias, which this vitest setup
// does not resolve -- only the titles matter here.
vi.mock("./channel-meta", () => ({
  CHANNEL_META: { base: { title: "BASE" }, ebay: { title: "eBay" }, shopify: { title: "Shopify" } },
}));

const { ApiError } = await import("./api-client");
const { apiErrorCode, describeConnectError, connectReturnPath, describeConnectionsLoadError, goConnect, oauthResultMessage, rememberConnectReturn } = await import("./channel-connect");

function memory() {
  const kept = new Map<string, string>();
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
}

describe("the way back from BASE or eBay", () => {
  const settings = "/billing/?tab=connections";
  const t = 1_800_000_000_000;

  it("is the page the button was pressed on", () => {
    const s = memory();
    rememberConnectReturn(s, "ebay", "/onboarding/?step=connect", t);
    expect(connectReturnPath(s, "ebay", t + 60_000)).toBe("/onboarding/?step=connect");
    // Read again (a page may ask twice): the same answer.
    expect(connectReturnPath(s, "ebay", t + 60_000)).toBe("/onboarding/?step=connect");
  });

  it("is the connection settings when nothing fits: another site, long ago, unreadable, or not a page of this service", () => {
    const s = memory();
    expect(connectReturnPath(s, "base", t)).toBe(settings);
    rememberConnectReturn(s, "ebay", "/dashboard/", t);
    expect(connectReturnPath(s, "base", t)).toBe(settings);
    expect(connectReturnPath(s, "ebay", t + 31 * 60_000)).toBe(settings);
    for (const path of ["//example.com/", "https://example.com/", "/\\example.com", ""]) {
      rememberConnectReturn(s, "ebay", path, t);
      expect(connectReturnPath(s, "ebay", t), path).toBe(settings);
    }
    s.setItem("connect-return", "{");
    expect(connectReturnPath(s, "ebay", t)).toBe(settings);
    const refused = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(() => rememberConnectReturn(refused, "ebay", "/dashboard/", t)).not.toThrow();
    expect(connectReturnPath(refused, "ebay", t)).toBe(settings);
  });

  it("goes there in the same tab, and stays when the address could not be made", async () => {
    signedIn = { access_token: "t" };
    const s = memory();
    const assign = vi.fn();
    vi.stubGlobal("window", { sessionStorage: s, location: { pathname: "/sync-errors/detail/", search: "?id=1", assign }, addEventListener: vi.fn() });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ url: "https://consent.example/" }), { status: 200 })));
    await goConnect("ebay");
    expect(assign).toHaveBeenCalledWith("https://consent.example/");
    expect(connectReturnPath(s, "ebay", Date.now())).toBe("/sync-errors/detail/?id=1");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    await expect(goConnect("base")).rejects.toBeInstanceOf(ApiError);
    expect(assign).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
    signedIn = null;
  });
});

describe("channel-connect", () => {
  it("reads the error code out of an admin-api JSON error body", () => {
    expect(apiErrorCode(new ApiError(503, JSON.stringify({ error: "channel_not_configured", channel: "base" })))).toBe("channel_not_configured");
    expect(apiErrorCode(new ApiError(500, "Internal Server Error"))).toBeNull();
    expect(apiErrorCode(new Error("x"))).toBeNull();
  });

  it("explains a channel the operator has not set up yet, instead of a raw error", () => {
    const message = describeConnectError("ebay", new ApiError(503, JSON.stringify({ error: "channel_not_configured" })));
    expect(message).toContain("eBay");
    expect(message).toContain("準備中");
  });

  it("tells an unpaid tenant why the connection state is missing", () => {
    expect(describeConnectionsLoadError(new ApiError(402, "{}"))).toContain("お支払い");
  });

  it("turns the OAuth callback's redirect query into a toast", () => {
    expect(oauthResultMessage("base", "connected")).toEqual({ message: "BASEと接続しました。", type: "success" });
    expect(oauthResultMessage("base", "connected_new_shop")).toMatchObject({ type: "error", message: expect.stringMatching(/^BASEと接続しました。前とは別のお店です。/) });
    expect(oauthResultMessage("base", "other_shop")).toMatchObject({ type: "error", message: expect.stringMatching(/^BASEの別のお店でログインしていたので/) });
    expect(oauthResultMessage("shopify", "denied")?.type).toBe("error");
    expect(oauthResultMessage("amazon", "connected")).toBeNull();
    expect(oauthResultMessage("base", "something-else")).toBeNull();
    expect(oauthResultMessage(null, null)).toBeNull();
  });
});
