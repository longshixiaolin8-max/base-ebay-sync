import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";

// The real storage client, so that what it makes of an answer is part of the test.
const net = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const client = createClient("https://storage.example", "key", { auth: { persistSession: false }, global: { fetch: ((u: RequestInfo | URL, i?: RequestInit) => net(String(u), i)) as typeof fetch } });
vi.mock("./supabase-client", () => ({ getSupabaseClient: () => client }));
const lib = await import("./new-listing");
const { photosHeldBack, sendPhotos } = await import("./photo-send");
import type { ChosenPhoto } from "./photo-send";

const says = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const good = says(200, { Key: "listing-photos/x" });
const photo = (key: string): ChosenPhoto => ({ key, file: new Blob([key]), small: new Blob([key]) });
let ends: Record<string, string>;
const ended = (key: string, end: { state: string; path?: string }) => void (ends[key] = end.path ?? end.state);
let given = 0;
const take = vi.fn(async (n: number) => Array.from({ length: n }, () => ({ path: `p${++given}`, token: "t" })));
beforeEach(() => {
  net.mockReset();
  take.mockClear();
  ends = {};
  given = 0;
});

it("sends again to the same place, which counts once, and only what is not through", async () => {
  const [a, b] = [photo("a"), photo("b")];
  net.mockImplementation(async (url) => (url.includes("/p2") ? Promise.reject(new TypeError("Failed to fetch")) : good()));
  await sendPhotos([a, b], take, ended);
  expect(ends).toEqual({ a: "p1", b: "failed" });
  net.mockReset().mockImplementation(good);
  await sendPhotos([b], take, ended);
  expect(ends).toEqual({ a: "p1", b: "p2" });
  expect(take).toHaveBeenCalledTimes(1);
  expect(net).toHaveBeenCalledTimes(1);
});

it("knows a photo that got through although its answer was lost", async () => {
  for (const [status, body] of [
    [400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" }],
    [409, { code: "ResourceAlreadyExists", message: "The resource already exists" }],
    [400, { code: "KeyAlreadyExists", message: "exists" }],
  ] as const) {
    net.mockImplementation(says(status, body));
    expect(await lib.uploadPhoto({ path: "p", token: "t" }, new Blob(["x"]))).toBe(true);
  }
});

it("asks for another place after a refusal, and keeps the place through a bad moment", async () => {
  const a = photo("a");
  for (const status of [500, 503, 429, 423]) {
    net.mockImplementation(says(status, { message: "busy" }));
    await sendPhotos([a], take, ended);
    expect([status, ends.a, take.mock.calls.length]).toEqual([status, "failed", 1]);
  }
  net.mockImplementation(says(400, { statusCode: "InvalidJWT", message: '"exp" claim timestamp check failed' }));
  await sendPhotos([a], take, ended);
  expect(ends.a).toBe("failed");
  net.mockImplementation(good);
  await sendPhotos([a], take, ended);
  expect([ends.a, take.mock.calls.length]).toEqual(["p2", 2]);
});

it("sends nothing new when no place can be had, but still what had one", async () => {
  net.mockImplementation(good);
  const had = { ...photo("had"), slot: { path: "old", token: "t" } };
  await expect(sendPhotos([photo("new"), had], () => Promise.reject(new Error("no")), ended)).rejects.toThrow("no");
  expect(ends).toEqual({ had: "old" });
});

it("tells a photo that cannot be read from one that is not through", async () => {
  net.mockImplementation(good);
  await sendPhotos([{ key: "bad", file: new Blob(["not a picture"]) }, photo("ok")], take, ended);
  expect(ends).toEqual({ bad: "unreadable", ok: "p2" });
  expect(photosHeldBack(0, 0)).toBeNull();
  expect(photosHeldBack(2, 0)).toContain("もう一度送る");
  expect(photosHeldBack(0, 1)).not.toContain("もう一度送る");
});
