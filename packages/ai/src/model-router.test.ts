import { describe, expect, it, vi } from "vitest";
import { GeminiCompatClient, meterModelClient, ModelRateLimitError, rateLimitScope } from "./model-client.js";
import { AiCapacityError, createPoolClient, type ModelQuotaStore } from "./model-router.js";

type Reply = { status: number; body?: unknown; text?: string };

/** A fake Gemini endpoint: one scripted reply per model (default: success). */
function fakeGemini(replies: Record<string, Reply | Reply[]> = {}) {
  const seen: Array<{ model: string; auth: string }> = [];
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    seen.push({ model: body.model, auth: (init.headers as Record<string, string>).Authorization! });
    const scripted = replies[body.model];
    const r = Array.isArray(scripted) ? (scripted.shift() ?? { status: 200 }) : (scripted ?? { status: 200 });
    if (r.status !== 200) return new Response(r.text ?? "", { status: r.status });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(r.body ?? { by: body.model }) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }),
      { status: 200 },
    );
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, seen };
}

/** In-memory store with per-model daily counts, mirroring the database one. */
function memoryStore(limits: Record<string, number> = {}): ModelQuotaStore & { used: Record<string, number>; busy: Set<string> } {
  const used: Record<string, number> = {};
  const busy = new Set<string>();
  return {
    used,
    busy,
    async take(model) {
      if (busy.has(model)) return "busy";
      if ((used[model] ?? 0) >= (limits[model] ?? Infinity)) return "day";
      used[model] = (used[model] ?? 0) + 1;
      return "ok";
    },
    async release(model) {
      used[model] = Math.max(0, (used[model] ?? 0) - 1);
    },
    async markSpent(model, scope) {
      if (scope === "day") used[model] = Infinity;
      else busy.add(model);
    },
  };
}

const prompt = { system: "s", user: "u" };
const asError = (e: unknown) => e as AiCapacityError & ModelRateLimitError;
const base = { freeKey: "free-key", freeKeyBilling: "free" as const, now: () => new Date("2026-12-19T09:00:00Z") };

describe("createPoolClient", () => {
  it("serves from the first free model and reports the call as free", async () => {
    const g = fakeGemini();
    const metered = meterModelClient(createPoolClient({ ...base, kind: "photo", plan: "free", store: memoryStore(), fetchImpl: g.fetchImpl }));
    expect(await metered.client.generateJson(prompt)).toEqual({ by: "gemini-3.1-flash-lite" });
    expect(metered.calls).toEqual([{ model: "gemini-3.1-flash-lite", usage: { inputTokens: 100, outputTokens: 20 }, billing: "free" }]);
    expect(g.seen[0]!.auth).toBe("Bearer free-key");
  });

  it("moves to the next model when one is spent for the day, busy, or overloaded", async () => {
    const g = fakeGemini({
      "gemini-3.5-flash-lite": { status: 429, text: '{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}' },
      "gemma-4-26b-a4b-it": { status: 503 },
    });
    const store = memoryStore({ "gemini-3.1-flash-lite": 0 });
    const client = createPoolClient({ ...base, kind: "photo", plan: "standard", store, fetchImpl: g.fetchImpl });
    expect(await client.generateJson(prompt)).toEqual({ by: "gemma-4-31b-it" });
    expect(g.seen.map((s) => s.model)).toEqual(["gemini-3.5-flash-lite", "gemma-4-26b-a4b-it", "gemma-4-31b-it"]);
    expect(store.busy.has("gemini-3.5-flash-lite")).toBe(true);
    expect(store.used["gemma-4-26b-a4b-it"]).toBe(0); // the overloaded call was given back
  });

  it("marks a model spent for the day when the 429 names a daily quota", async () => {
    const g = fakeGemini({ "gemini-3.1-flash-lite": { status: 429, text: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" } });
    const store = memoryStore();
    await createPoolClient({ ...base, kind: "text", plan: "free", store, fetchImpl: g.fetchImpl }).generateJson(prompt);
    expect(store.used["gemini-3.1-flash-lite"]).toBe(Infinity);
  });

  it("asks the caller to wait a minute when models are only busy", async () => {
    const store = memoryStore();
    for (const m of ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemma-4-26b-a4b-it", "gemma-4-31b-it"]) store.busy.add(m);
    const g = fakeGemini();
    const err = asError(await createPoolClient({ ...base, kind: "photo", plan: "pro", paidKey: "paid-key", store, fetchImpl: g.fetchImpl })
      .generateJson(prompt)
      .catch((e: unknown) => e));
    expect(err).toBeInstanceOf(AiCapacityError);
    expect(err.reason).toBe("busy");
    expect(err.retryAt.toISOString()).toBe("2026-12-19T09:01:00.000Z");
    expect(g.seen).toHaveLength(0); // busy models are not even called, and nothing is billed
  });

  const allSpent = () =>
    memoryStore({ "gemini-3.1-flash-lite": 0, "gemini-3.5-flash-lite": 0, "gemma-4-26b-a4b-it": 0, "gemma-4-31b-it": 0 });

  it("never sends a Free plan call to the paid key, even with the whole pool spent", async () => {
    const g = fakeGemini();
    const err = asError(await createPoolClient({ ...base, kind: "photo", plan: "free", paidKey: "paid-key", store: allSpent(), fetchImpl: g.fetchImpl })
      .generateJson(prompt)
      .catch((e: unknown) => e));
    expect(err).toBeInstanceOf(AiCapacityError);
    expect(err.reason).toBe("free_pool_spent");
    expect(err.retryAt.toISOString()).toBe("2026-12-20T08:00:00.000Z"); // midnight Pacific = 17:00 JST
    expect(g.seen).toHaveLength(0);
  });

  it("lets a paying plan use the paid key only once the whole pool is spent for the day", async () => {
    const g = fakeGemini();
    const metered = meterModelClient(
      createPoolClient({ ...base, kind: "photo", plan: "standard", paidKey: "paid-key", store: allSpent(), fetchImpl: g.fetchImpl }),
    );
    await metered.client.generateJson(prompt);
    expect(g.seen).toEqual([{ model: "gemini-3.1-flash-lite", auth: "Bearer paid-key" }]);
    expect(metered.calls[0]!.billing).toBe("paid");
  });

  it("waits for the reset instead of paying when no paid key is configured", async () => {
    const g = fakeGemini();
    const err = asError(await createPoolClient({ ...base, kind: "photo", plan: "business", store: allSpent(), fetchImpl: g.fetchImpl }).generateJson(prompt).catch((e: unknown) => e));
    expect(err.reason).toBe("free_pool_spent");
    expect(g.seen).toHaveLength(0);
  });

  it("passes through an error that is not about capacity (and keeps the request counted)", async () => {
    const g = fakeGemini({ "gemini-3.1-flash-lite": { status: 400 } });
    const store = memoryStore();
    await expect(createPoolClient({ ...base, kind: "text", plan: "free", store, fetchImpl: g.fetchImpl }).generateJson(prompt)).rejects.toThrow(/Gemini API error 400/);
    expect(store.used["gemini-3.1-flash-lite"]).toBe(1);
  });
});

describe("GeminiCompatClient", () => {
  it("sends photos as data URLs ahead of the text, with the key as a Bearer token", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 }));
    await new GeminiCompatClient({ apiKey: "k", model: "gemma-4-26b-a4b-it", billing: "free", fetchImpl: fetchImpl as unknown as typeof fetch }).generateJson({
      system: "s",
      user: "u",
      images: [{ mimeType: "image/jpeg", data: new Uint8Array([0xff, 0xd8, 0xff]) }],
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
    const body = JSON.parse(init.body as string);
    expect(body.messages[1].content).toEqual([{ type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/" } }, { type: "text", text: "u" }]);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("passes a public photo URL through for Google to fetch", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 }));
    const photoUrl = "https://base-ec2.akamaized.net/images/item/origin/a.jpg";
    await new GeminiCompatClient({ apiKey: "k", model: "gemini-3.1-flash-lite", billing: "free", fetchImpl: fetchImpl as unknown as typeof fetch }).generateJson({
      system: "s",
      user: "u",
      images: [{ mimeType: "image/jpeg", url: photoUrl }],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.messages[1].content[0]).toEqual({ type: "image_url", image_url: { url: photoUrl } });
  });

  it("turns 429 into a rate-limit error without keeping the body", async () => {
    const fetchImpl = vi.fn(async () => new Response("secret prompt echo ... PerDay ...", { status: 429 }));
    const err = asError(await new GeminiCompatClient({ apiKey: "k", model: "m", billing: "free", fetchImpl: fetchImpl as unknown as typeof fetch }).generateJson(prompt).catch((e: unknown) => e));
    expect(err).toBeInstanceOf(ModelRateLimitError);
    expect(err.scope).toBe("day");
    expect(err.message).not.toMatch(/secret/);
    expect(rateLimitScope("")).toBe("unknown");
  });
});
