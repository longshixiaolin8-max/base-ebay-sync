import { afterEach, describe, expect, it, vi } from "vitest";
import { createAIModelClient, GeminiModelClient, MAX_OUTPUT_TOKENS, meterModelClient, OpenAIModelClient, parseModelJson } from "./model-client.js";

describe("parseModelJson", () => {
  it("parses plain JSON", () => {
    expect(parseModelJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("strips markdown JSON code fences before parsing", () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("does not persist sensitive model output inside parse errors", () => {
    const canary = "TOP_SECRET_ACCESS_TOKEN_DO_NOT_LOG";
    expect(() => parseModelJson(canary)).toThrow(/not valid JSON/);
    try {
      parseModelJson(canary);
    } catch (error) {
      expect(String(error)).not.toContain(canary);
    }
  });

  it("drops Gemma's leading <thought> block and unwraps the one object it put in an array", () => {
    // Shape seen from gemma-4-26b-a4b-it on 2026-12-19.
    expect(parseModelJson('<thought>Title: "X" {not json}</thought>[{"title": "STREET FIGHTER", "modelNumber": "PLJM 17200"}]')).toEqual({
      title: "STREET FIGHTER",
      modelNumber: "PLJM 17200",
    });
    expect(parseModelJson('<thought>\nx\n</thought>\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseModelJson("[1,2]")).toEqual([1, 2]);
    expect(parseModelJson('[{"a":1},{"a":2}]')).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("throws a descriptive error for non-JSON output", () => {
    expect(() => parseModelJson("not json at all")).toThrow(/not valid JSON/);
  });
});

describe("createAIModelClient", () => {
  it("defaults to Gemini (the free-tier-friendly provider) when AI_PROVIDER isn't set", () => {
    const client = createAIModelClient({ GEMINI_API_KEY: "g-key" });
    expect(client).toBeInstanceOf(GeminiModelClient);
  });

  it("throws a clear error when the default Gemini provider has no API key configured", () => {
    expect(() => createAIModelClient({})).toThrow(/GEMINI_API_KEY is required/);
  });

  it("switches to OpenAI when AI_PROVIDER=openai is set explicitly", () => {
    const client = createAIModelClient({ AI_PROVIDER: "openai", OPENAI_API_KEY: "o-key" });
    expect(client).toBeInstanceOf(OpenAIModelClient);
  });

  it("throws a clear error when AI_PROVIDER=openai has no API key configured", () => {
    expect(() => createAIModelClient({ AI_PROVIDER: "openai" })).toThrow(/OPENAI_API_KEY is required/);
  });
});

describe("GeminiModelClient", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("sends the system/user prompt to Gemini's generateContent endpoint and parses its JSON text", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '{"titleEn":"Item"}' }] } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = new GeminiModelClient({ apiKey: "g-key" });
    const result = await client.generateJson({ system: "sys", user: "usr" });

    expect(result).toEqual({ titleEn: "Item" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("models/gemini-3.1-flash-lite:generateContent");
    // The key is sent as a header, never in the URL (URLs end up in logs).
    expect(String(url)).not.toContain("g-key");
    expect((init as RequestInit).headers).toMatchObject({ "x-goog-api-key": "g-key" });
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.systemInstruction).toEqual({ parts: [{ text: "sys" }] });
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "usr" }] }]);
  });

  it("sends photos as inlineData parts ahead of the text", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await new GeminiModelClient({ apiKey: "g-key" }).generateJson({
      system: "sys",
      user: "usr",
      images: [{ mimeType: "image/jpeg", data: new Uint8Array([0xff, 0xd8, 0xff]) }],
    });

    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.contents[0].parts).toEqual([{ inlineData: { mimeType: "image/jpeg", data: "/9j/" } }, { text: "usr" }]);
  });

  it("refuses photo URLs (they go through the AI pool's client) without calling Google", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(
      new GeminiModelClient({ apiKey: "g-key" }).generateJson({
        system: "sys",
        user: "usr",
        images: [{ mimeType: "image/jpeg", url: "https://base-ec2.akamaized.net/images/item/origin/a.jpg" }],
      }),
    ).rejects.toThrow(/bytes only/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("joins every non-thought text part of the answer", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "thinking...", thought: true }, { text: '{"a":' }, { text: "1}" }] } }],
      }),
    }) as unknown as typeof fetch;

    await expect(new GeminiModelClient({ apiKey: "k" }).generateJson({ system: "s", user: "u" })).resolves.toEqual({ a: 1 });
  });

  it("throws a status-only error (never the response body) on a non-2xx response", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 429 }) as unknown as typeof fetch;

    await expect(new GeminiModelClient({ apiKey: "g-key" }).generateJson({ system: "s", user: "u" })).rejects.toThrow(
      /Gemini API error 429/,
    );
  });

  it("throws when the response has no text content to parse", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ candidates: [] }) }) as unknown as typeof fetch;

    await expect(new GeminiModelClient({ apiKey: "g-key" }).generateJson({ system: "s", user: "u" })).rejects.toThrow(
      /contained no text content/,
    );
  });
});

describe("metering", () => {
  it("reports Gemini token usage (thinking counted as output) and caps output tokens", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }],
        usageMetadata: { promptTokenCount: 2500, candidatesTokenCount: 1000, thoughtsTokenCount: 200 },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const metered = meterModelClient(new GeminiModelClient({ apiKey: "k", model: "gemini-2.5-flash-lite" }));
    expect(await metered.client.generateJson({ system: "s", user: "u" })).toEqual({ a: 1 });
    expect(metered.calls).toEqual([{ model: "gemini-2.5-flash-lite", usage: { inputTokens: 2500, outputTokens: 1200 } }]);
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.generationConfig.maxOutputTokens).toBe(MAX_OUTPUT_TOKENS);
    vi.unstubAllGlobals();
  });

  it("refuses image prompts on OpenAI instead of silently dropping the photos", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      new OpenAIModelClient({ apiKey: "k" }).generateJson({
        system: "s",
        user: "u",
        images: [{ mimeType: "image/png", data: new Uint8Array([1]) }],
      }),
    ).rejects.toThrow(/does not support image prompts/);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("reports OpenAI usage, and null usage when the provider omits it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) }),
    );
    const a = meterModelClient(new OpenAIModelClient({ apiKey: "k" }));
    await a.client.generateJson({ system: "s", user: "u" });
    expect(a.calls).toEqual([{ model: "gpt-4o-mini", usage: { inputTokens: 10, outputTokens: 5 } }]);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: "{}" } }] }) }));
    const b = meterModelClient(new OpenAIModelClient({ apiKey: "k" }));
    await b.client.generateJson({ system: "s", user: "u" });
    expect(b.calls[0]!.usage).toBeNull();
    vi.unstubAllGlobals();
  });

  it("records an unmetered call from a plain client as unknown usage", async () => {
    const m = meterModelClient({ generateJson: async () => ({ ok: true }) });
    await m.client.generateJson({ system: "s", user: "u" });
    expect(m.calls).toEqual([{ model: "unknown", usage: null }]);
  });
});
