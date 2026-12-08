import { beforeEach, describe, expect, it, vi } from "vitest";

const endMock = vi.fn().mockResolvedValue(undefined);
const createDbClientMock = vi.fn(() => ({ $client: { end: endMock } }));
vi.mock("@ai-ec/db", () => ({
  createDbClient: () => createDbClientMock(),
  createDbIdempotencyStore: vi.fn(),
}));
vi.mock("./env.js", () => ({ getDbConfig: () => ({ connectionString: "postgres://x" }) }));

const { getDb, runInRequestScope } = await import("./db.js");

describe("getDb request scope (Cloudflare Workers)", () => {
  beforeEach(() => {
    createDbClientMock.mockClear();
    endMock.mockClear();
  });

  it("gives one client per request, shared within the request, and closes it at the end", async () => {
    const [a1, a2] = await runInRequestScope(async () => {
      const first = getDb();
      await Promise.resolve();
      return [first, getDb()];
    });
    const b = await runInRequestScope(async () => getDb());

    expect(a1).toBe(a2);
    expect(b).not.toBe(a1);
    expect(createDbClientMock).toHaveBeenCalledTimes(2);
    expect(endMock).toHaveBeenCalledTimes(2);
  });

  it("keeps concurrent requests apart", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = runInRequestScope(async () => {
      const db = getDb();
      await gate;
      return [db, getDb()];
    });
    const fast = await runInRequestScope(async () => getDb());
    release();
    const [s1, s2] = await slow;

    expect(s1).toBe(s2);
    expect(fast).not.toBe(s1);
  });

  it("closes the client even when the request throws, and opens none if the DB was never used", async () => {
    await expect(
      runInRequestScope(async () => {
        getDb();
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(endMock).toHaveBeenCalledTimes(1);

    await runInRequestScope(async () => "no db");
    expect(createDbClientMock).toHaveBeenCalledTimes(1);
  });

  it("outside a request scope (Node), reuses one client across calls", () => {
    expect(getDb()).toBe(getDb());
  });
});
