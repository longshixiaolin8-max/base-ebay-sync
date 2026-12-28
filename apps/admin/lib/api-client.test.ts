import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiErrorText, INTERNAL_ERROR_MESSAGE, isDraftChanged, toApiError } from "./api-client";

describe("toApiError", () => {
  it("hides internal SQL details from 5xx internal_error bodies", () => {
    const body = JSON.stringify({ error: "internal_error", message: 'Failed query: select "plan" from "tenants"' });
    const err = toApiError(500, body);
    expect(err.status).toBe(500);
    expect(err.message).toBe(INTERNAL_ERROR_MESSAGE);
    expect(err.message).not.toContain("select");
  });

  it("keeps 4xx bodies untouched (pages read them)", () => {
    const body = JSON.stringify({ error: "plan_limit", message: "上限です" });
    expect(toApiError(409, body).message).toBe(body);
  });

  it("keeps meaningful 503 bodies and non-JSON bodies", () => {
    const body = JSON.stringify({ error: "fx_unavailable" });
    expect(toApiError(503, body).message).toBe(body);
    expect(toApiError(502, "Bad Gateway").message).toBe("Bad Gateway");
    expect(toApiError(500, "", "Internal Server Error").message).toBe("Internal Server Error");
  });
});

describe("isDraftChanged", () => {
  it("tells an approval of English written again from every other refusal", () => {
    const changed = toApiError(409, JSON.stringify({ error: "draft_changed", message: "新しい文を確かめてください。" }));
    expect([isDraftChanged(changed), apiErrorText(changed)]).toEqual([true, "新しい文を確かめてください。"]);
    expect(isDraftChanged(toApiError(409, JSON.stringify({ error: "already_published" })))).toBe(false);
    expect(isDraftChanged(toApiError(500, JSON.stringify({ error: "internal_error", message: "draft_changed" })))).toBe(false);
    expect(isDraftChanged(new Error('"draft_changed"'))).toBe(false);
  });
});

describe("apiGet sharing identical requests", () => {
  // Late import so the mocks below apply.
  async function load() {
    vi.resetModules();
    vi.doMock("./supabase-client", () => ({
      getApiBaseUrl: () => "https://api.example",
      getCurrentSession: async () => ({ access_token: "tok" }),
    }));
    return import("./api-client");
  }
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it("sends one request for the same GET asked twice at once, giving each caller its own copy", async () => {
    const { apiGet } = await load();
    fetchMock.mockResolvedValue(ok({ plan: "standard" }));
    const [a, b] = await Promise.all([apiGet<{ plan: string }>("/admin/billing/status"), apiGet<{ plan: string }>("/admin/billing/status")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ plan: "standard" });
    a.plan = "changed";
    expect(b.plan).toBe("standard");
  });

  it("reuses an answer for 2 seconds, then asks again; other paths are separate", async () => {
    const { apiGet, SHARE_GET_MS } = await load();
    fetchMock.mockImplementation(async () => ok({ n: fetchMock.mock.calls.length }));
    expect(await apiGet("/admin/usage")).toEqual({ n: 1 });
    vi.advanceTimersByTime(SHARE_GET_MS);
    expect(await apiGet("/admin/usage")).toEqual({ n: 1 });
    expect(await apiGet("/admin/today")).toEqual({ n: 2 });
    vi.advanceTimersByTime(1);
    expect(await apiGet("/admin/usage")).toEqual({ n: 3 });
  });

  it("forgets shared answers on any write, so data read after a change is fresh", async () => {
    const { apiGet, apiPost } = await load();
    fetchMock.mockImplementation(async () => ok({ n: fetchMock.mock.calls.length }));
    expect(await apiGet("/admin/products/list")).toEqual({ n: 1 });
    await apiPost("/admin/products/p1/approve");
    expect(await apiGet("/admin/products/list")).toEqual({ n: 3 });
  });

  it("does not keep a failure: the next call asks again", async () => {
    const { apiGet } = await load();
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 })).mockResolvedValueOnce(ok({ fine: true }));
    await expect(apiGet("/admin/today")).rejects.toMatchObject({ status: 503 });
    expect(await apiGet("/admin/today")).toEqual({ fine: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("a connection that breaks or never answers", () => {
  const fetchMock = vi.fn();
  let session: () => Promise<{ access_token: string } | null>;
  async function load() {
    vi.resetModules();
    vi.doMock("./supabase-client", () => ({ getApiBaseUrl: () => "https://api.example", getCurrentSession: () => session() }));
    return { ...(await import("./api-client")), ...(await import("./api-error-text")), ...(await import("./return-to")) };
  }
  beforeEach(() => {
    session = async () => ({ access_token: "tok" });
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const never = () => new Promise<never>(() => {});
  /** What became of it by now: still waiting, done, or the sentence shown. */
  const watch = (p: Promise<unknown>) => {
    const seen = { now: "waiting" };
    p.then(() => (seen.now = "done"), (err: unknown) => (seen.now = apiErrorText(err)));
    return seen;
  };

  it("gives up reading after a minute, stops the request, and asks anew the next time", async () => {
    const m = await load();
    fetchMock.mockImplementation(never);
    const read = watch(m.apiGet("/admin/orders"));
    await vi.advanceTimersByTimeAsync(m.READ_WAIT_MS - 1);
    expect(read.now).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(read.now).toBe(m.OFFLINE_MESSAGE);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).signal!.aborted).toBe(true);
    fetchMock.mockImplementation(async () => new Response("{}"));
    await m.apiGet("/admin/orders");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("also gives up on an answer that stops half way, and on a sign-in that is never renewed", async () => {
    const m = await load();
    fetchMock.mockImplementation(async () => ({ ok: true, json: never }));
    const half = watch(m.apiGet("/admin/orders"));
    await vi.advanceTimersByTimeAsync(m.READ_WAIT_MS);
    expect(half.now).toBe(m.OFFLINE_MESSAGE);

    fetchMock.mockClear();
    let renew!: (s: { access_token: string }) => void;
    session = () => new Promise((r) => (renew = r));
    const approve = watch(m.apiPost("/admin/products/p1/approve-ebay-listing", {}));
    await vi.advanceTimersByTimeAsync(m.WRITE_WAIT_MS);
    expect(approve.now).toBe(m.OFFLINE_MESSAGE); // it never left the phone
    renew({ access_token: "late" });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled(); // and does not leave it after the seller was told so
  });

  it("does not say a change failed when only its answer was lost", async () => {
    const m = await load();
    for (const lost of ["Failed to fetch", "Load failed", "The network connection was lost.", "network error"]) {
      fetchMock.mockRejectedValue(new TypeError(lost));
      expect(apiErrorText(await m.apiPost("/admin/orders/o1/status", {}).catch((e: unknown) => e)), lost).toBe(m.MAYBE_DONE_MESSAGE);
      expect(apiErrorText(await m.apiGet("/admin/orders").catch((e: unknown) => e)), lost).toBe(m.OFFLINE_MESSAGE);
    }
    fetchMock.mockImplementation(never);
    const change = watch(m.apiPatch("/admin/tenant", {}));
    await vi.advanceTimersByTimeAsync(m.READ_WAIT_MS);
    expect(change.now).toBe("waiting"); // listing with photos may take longer than a read
    await vi.advanceTimersByTimeAsync(m.WRITE_WAIT_MS - m.READ_WAIT_MS);
    expect(change.now).toBe(m.MAYBE_DONE_MESSAGE);
  });

  it("says plainly that nothing was sent while the phone is offline", async () => {
    const m = await load();
    vi.stubGlobal("navigator", { onLine: false });
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(apiErrorText(await m.apiPost("/admin/orders/o1/status", {}).catch((e: unknown) => e))).toBe(m.OFFLINE_MESSAGE);
  });

  it("keeps a refusal as it is, knows its own error as a lost connection, and leaves a bug a bug", async () => {
    const m = await load();
    fetchMock.mockResolvedValue(new Response('{"error":"invalid_transition"}', { status: 409 }));
    await expect(m.apiPost("/x")).rejects.toMatchObject({ status: 409, message: '{"error":"invalid_transition"}' });
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(m.isConnectionLost(await m.apiGet("/y").catch((e: unknown) => e))).toBe(true);
    fetchMock.mockRejectedValue(new TypeError("x is not a function"));
    await expect(m.apiGet("/z")).rejects.toThrow("x is not a function");
    session = async () => null;
    await expect(m.apiGet("/w")).rejects.toMatchObject({ status: 401 });
  });
});
