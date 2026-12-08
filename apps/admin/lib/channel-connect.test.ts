import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase-client", () => ({ getApiBaseUrl: () => "", getCurrentSession: async () => null }));
// channel-meta pulls in React icon components via the "@/" alias, which this vitest setup
// does not resolve -- only the titles matter here.
vi.mock("./channel-meta", () => ({
  CHANNEL_META: { base: { title: "BASE" }, ebay: { title: "eBay" }, shopify: { title: "Shopify" } },
}));

const { ApiError } = await import("./api-client");
const { apiErrorCode, describeConnectError, describeConnectionsLoadError, oauthResultMessage } = await import("./channel-connect");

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
    expect(oauthResultMessage("shopify", "denied")?.type).toBe("error");
    expect(oauthResultMessage("amazon", "connected")).toBeNull();
    expect(oauthResultMessage("base", "something-else")).toBeNull();
    expect(oauthResultMessage(null, null)).toBeNull();
  });
});
