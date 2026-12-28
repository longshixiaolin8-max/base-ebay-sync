import { beforeEach, describe, expect, it, vi } from "vitest";

const getProduct = vi.fn();
const accounts = vi.fn();
const usage = { hour: 0, day: 0 };
vi.mock("@ai-ec/adapter-base", () => ({
  BaseAdapter: class {
    getProduct = getProduct;
  },
}));
vi.mock("./secrets.js", () => ({
  getAppCredentials: async () => ({ clientId: "c", clientSecret: "s" }),
  getValidAccessToken: async () => "tok",
  listConnectedAccountIds: (...a: unknown[]) => accounts(...a),
}));
vi.mock("@ai-ec/db", () => ({ readApiUsage: async () => usage, addApiUsage: async () => undefined, markApiQuotaSpent: async () => undefined }));

const { checkBaseItemForEbay } = await import("./base-item-check.js");
const check = (sku = "base-123") => checkBaseItemForEbay({} as never, "tenant-a", sku);

describe("checkBaseItemForEbay", () => {
  beforeEach(() => {
    usage.hour = 0;
    getProduct.mockReset().mockResolvedValue({ externalId: "123" });
    accounts.mockReset().mockResolvedValue(["shop-1"]);
  });

  it("asks BASE for the item and lets one without variations through", async () => {
    expect(await check()).toBe("ok");
    expect(getProduct).toHaveBeenCalledWith("tok", "123");
    expect(accounts).toHaveBeenCalledWith({}, "tenant-a", "base");
  });

  it("holds an item with variations, one BASE no longer has, and one whose shop is disconnected", async () => {
    getProduct.mockResolvedValueOnce({ externalId: "123", hasVariations: true });
    expect(await check()).toBe("variations");
    getProduct.mockResolvedValueOnce(null);
    expect(await check()).toBe("not_found");
    accounts.mockResolvedValueOnce([]);
    expect(await check()).toBe("not_connected");
  });

  it("tells an item hidden from the shop apart, after what cannot be listed at all", async () => {
    getProduct.mockResolvedValueOnce({ externalId: "123", hidden: true });
    expect(await check()).toBe("hidden");
    getProduct.mockResolvedValueOnce({ externalId: "123", hidden: true, hasVariations: true });
    expect(await check()).toBe("variations");
  });

  it("waits while BASE's limit is spent, and never says ok when BASE cannot be read", async () => {
    usage.hour = 5_000;
    expect(await check()).toBe("quota");
    expect(getProduct).not.toHaveBeenCalled();
    usage.hour = 0;
    getProduct.mockRejectedValueOnce(new Error("BASE 500"));
    await expect(check()).rejects.toThrow("BASE 500");
  });

  it("does not ask BASE about a product made here for eBay", async () => {
    expect(await check("app-NL1")).toBe("ok");
    expect(accounts).not.toHaveBeenCalled();
  });
});
