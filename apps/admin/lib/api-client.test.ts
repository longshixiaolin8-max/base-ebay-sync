import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiErrorText, ApiError, INTERNAL_ERROR_MESSAGE, toApiError } from "./api-client";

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

describe("apiErrorText", () => {
  it("shows the server's plain reason, else the error text as it is", () => {
    expect(apiErrorText(new ApiError(409, JSON.stringify({ error: "x", message: "写真が足りません" })))).toBe("写真が足りません");
    expect(apiErrorText(new ApiError(409, JSON.stringify({ error: "already_published" })))).toBe('{"error":"already_published"}');
    expect(apiErrorText(new Error("通信できません"))).toBe("通信できません");
  });
});
