import { afterEach, describe, expect, it, vi } from "vitest";
import { createAIModelClient, GeminiModelClient, OpenAIModelClient, parseModelJson } from "./model-client.js";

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
    expect(String(url)).toContain("models/gemini-2.5-flash:generateContent?key=g-key");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.systemInstruction).toEqual({ parts: [{ text: "sys" }] });
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "usr" }] }]);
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
