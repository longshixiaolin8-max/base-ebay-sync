import { afterEach, describe, expect, it } from "vitest";
import { oauthCallbackResult } from "./oauth-result.js";

describe("oauthCallbackResult", () => {
  const original = process.env.ADMIN_APP_URL;
  afterEach(() => {
    if (original === undefined) delete process.env.ADMIN_APP_URL;
    else process.env.ADMIN_APP_URL = original;
  });

  it("redirects back to the connection settings tab with the channel and outcome", () => {
    process.env.ADMIN_APP_URL = "https://app.example.com/";
    expect(oauthCallbackResult("base", "connected", { statusCode: 200, body: "ok" })).toEqual({
      statusCode: 302,
      headers: { Location: "https://app.example.com/billing/?tab=connections&oauth=base&result=connected", "Cache-Control": "no-store" },
      body: "",
    });
  });

  it("falls back to the plain response when ADMIN_APP_URL is not set", () => {
    delete process.env.ADMIN_APP_URL;
    expect(oauthCallbackResult("ebay", "provider_error", { statusCode: 502, body: "eBay authorization failed" })).toEqual({
      statusCode: 502,
      body: "eBay authorization failed",
    });
  });
});
