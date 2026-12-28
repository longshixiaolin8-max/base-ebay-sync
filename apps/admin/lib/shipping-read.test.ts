import { describe, expect, it, vi } from "vitest";
import type { Parcel } from "./shipping-list";
import { readEach, readEbayPages, unreadNote } from "./shipping-read";

const parcel = (id: string, channel = "base", over: Partial<Parcel> = {}) => ({ key: `${channel}:${id}`, channel, externalOrderId: id, lines: [], ebay: null, base: null, stops: [], dueAt: 0, ...over }) as Parcel;
const fail = (status?: number) => Object.assign(new Error('{"error":"x","message":"読めませんでした。"}'), status ? { status } : {});
const run = async (ids: string[], bad: Record<string, Error>, before: string[] = [], atMost = 50) => {
  const asked: string[] = [];
  const res = await readEach(ids.map((id) => parcel(id)), new Set(before), async (p) => {
    asked.push(p.externalOrderId);
    if (bad[p.externalOrderId]) throw bad[p.externalOrderId];
  }, atMost);
  return { ...res, asked };
};

describe("reading the addresses one by one", () => {
  it("goes on after an order that cannot be read, and leaves it for last the next time", async () => {
    expect(await run(["1", "2", "3"], { "1": fail(502) })).toEqual({ asked: ["1", "2", "3"], failed: ["1"], done: ["2", "3"], stopped: null });
    expect((await run(["1", "2", "3"], {}, ["1"], 2)).asked).toEqual(["2", "3"]);
  });

  it("stops when the site does not answer at all, and the next press begins with the others", async () => {
    const bad = Object.fromEntries(["1", "2", "3", "4"].map((id) => [id, fail(502)]));
    const first = await run(["1", "2", "3", "4", "5"], bad);
    expect(first).toMatchObject({ asked: ["1", "2", "3"], stopped: expect.any(String) });
    expect((await run(["1", "2", "3", "4", "5"], bad, first.failed)).asked.slice(0, 2)).toEqual(["4", "5"]);
    // Two bad ones, one good, two bad ones: not in a row.
    expect((await run(["1", "2", "ok", "3", "4"], bad)).stopped).toBeNull();
  });

  it("asks no more once the quota is spent, the sign-in is gone, BASE is not connected or the line is down", async () => {
    for (const err of [fail(429), fail(401), fail(409), fail(500), fail()]) {
      expect(await run(["1", "2"], { "1": err })).toMatchObject({ asked: ["1"], failed: [], stopped: expect.any(String) });
    }
  });
});

describe("what eBay says about the orders to send", () => {
  const e = { shipBy: null } as never;
  it("reads every page, and keeps what came before a failure", async () => {
    const pages: Record<number, unknown> = { 0: { orders: { a: e }, nextOffset: 200 }, 200: { orders: { b: e }, nextOffset: null } };
    const got: string[] = [];
    await readEbayPages(async (o) => pages[o] as never, (orders) => got.push(...Object.keys(orders)));
    expect(got).toEqual(["a", "b"]);
    await expect(readEbayPages(async (o) => (o ? Promise.reject(new Error("x")) : (pages[0] as never)), (orders) => got.push(...Object.keys(orders)))).rejects.toThrow();
    expect(got).toEqual(["a", "b", "a"]);
  });

  it("never goes round in circles", async () => {
    const get = vi.fn(async () => ({ orders: {}, nextOffset: 0 }));
    await readEbayPages(get, () => undefined);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

it("says on the parcel that nobody looked, only after trying", () => {
  const no = { ebay: false, baseFailed: new Set<string>() };
  expect(unreadNote(parcel("1", "ebay"), no)).toBeNull();
  expect(unreadNote(parcel("1", "ebay"), { ...no, ebay: true })).toContain("eBay の注文画面");
  expect(unreadNote(parcel("1", "ebay", { ebay: {} as never }), { ...no, ebay: true })).toBeNull();
  expect(unreadNote(parcel("1"), { ebay: true, baseFailed: new Set(["2"]) })).toBeNull();
  expect(unreadNote(parcel("1"), { ebay: true, baseFailed: new Set(["1"]) })).toContain("BASE の管理画面");
  expect(unreadNote(parcel("1", "base", { base: {} as never }), { ebay: true, baseFailed: new Set(["1"]) })).toBeNull();
});
