import { afterEach, describe, expect, it, vi } from "vitest";

const KEYS = [
  "BASE_APP_CLIENT_ID", "BASE_APP_CLIENT_SECRET",
  "EBAY_APP_CLIENT_ID", "EBAY_APP_CLIENT_SECRET", "EBAY_APP_RU_NAME",
  "SHOPIFY_APP_CLIENT_ID", "SHOPIFY_APP_CLIENT_SECRET",
  "BASE_APP_CREDENTIALS", "EBAY_APP_CREDENTIALS", "SHOPIFY_APP_CREDENTIALS",
];

describe("loadImplementedChannelAdapters", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function load() {
    // Fresh module: getAppCredentials caches per channel for the life of the module.
    const { loadImplementedChannelAdapters } = await import("./channel-adapters.js");
    return loadImplementedChannelAdapters();
  }

  it("builds only the channels whose app credentials are configured", async () => {
    for (const key of KEYS) vi.stubEnv(key, "");
    vi.stubEnv("BASE_APP_CLIENT_ID", "base-id");
    vi.stubEnv("BASE_APP_CLIENT_SECRET", "base-secret");
    vi.stubEnv("EBAY_APP_CLIENT_ID", "ebay-id");
    vi.stubEnv("EBAY_APP_CLIENT_SECRET", "ebay-secret");
    vi.stubEnv("EBAY_APP_RU_NAME", "ru-name");

    const adapters = await load();
    expect(Object.keys(adapters).sort()).toEqual(["base", "ebay"]);
    expect(adapters.shopify).toBeUndefined();
  });

  it("returns no adapters, rather than throwing, when nothing is configured", async () => {
    for (const key of KEYS) vi.stubEnv(key, "");
    expect(await load()).toEqual({});
  });
});
