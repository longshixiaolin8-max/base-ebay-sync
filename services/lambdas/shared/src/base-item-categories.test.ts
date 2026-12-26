import { beforeEach, describe, expect, it, vi } from "vitest";

const getItemCategories = vi.fn();
const accounts = vi.fn();
const usage = { hour: 0, day: 0 };
vi.mock("@ai-ec/adapter-base", () => ({
  BaseAdapter: class {
    getItemCategories = getItemCategories;
  },
}));
vi.mock("./secrets.js", () => ({
  getAppCredentials: async () => ({ clientId: "c", clientSecret: "s" }),
  getValidAccessToken: async () => "tok",
  listConnectedAccountIds: (...a: unknown[]) => accounts(...a),
}));
vi.mock("@ai-ec/db", () => ({ readApiUsage: async () => usage, addApiUsage: async () => undefined, markApiQuotaSpent: async () => undefined }));

const { readBaseItemCategories } = await import("./base-item-categories.js");
const read = (sku = "base-123") => readBaseItemCategories({} as never, "tenant-a", sku);

describe("readBaseItemCategories", () => {
  beforeEach(() => {
    usage.hour = 0;
    getItemCategories.mockReset().mockResolvedValue({ own: ["リング"], above: [] });
    accounts.mockReset().mockResolvedValue(["shop-1"]);
  });

  it("asks BASE for a BASE item only", async () => {
    expect(await read()).toEqual({ own: ["リング"], above: [] });
    expect(getItemCategories).toHaveBeenCalledWith("tok", "123");
    expect(await read("app-1")).toBeNull();
    expect(getItemCategories).toHaveBeenCalledTimes(1);
  });

  it("gives up quietly when BASE is disconnected, its limit is spent, or it answers with an error", async () => {
    accounts.mockResolvedValueOnce([]);
    expect(await read()).toBeNull();
    getItemCategories.mockRejectedValueOnce(new Error("BASE API error (500)"));
    expect(await read()).toBeNull();
    usage.hour = 5_000;
    expect(await read()).toBeNull();
  });
});
