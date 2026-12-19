/** Minimal provider abstraction so the generation pipeline doesn't care whether the
 *  configured backend is OpenAI or Google Gemini. */
import type { TokenUsage } from "@ai-ec/core";

/** A photo sent with a prompt (bytes as read, metadata already removed by the caller). */
export interface PromptImage {
  mimeType: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
  data: Uint8Array;
}

/** System and user text, plus photos for a model that can read them. */
export interface ModelPrompt {
  system: string;
  user: string;
  images?: PromptImage[];
}

export interface AIModelClient {
  /** Sends system+user prompts, returns the raw parsed JSON the model produced. */
  generateJson(prompt: ModelPrompt): Promise<unknown>;
  /** Same call, also reporting which model answered and the tokens it billed (null when the
   *  provider's response omitted usage). Implemented by the built-in clients; optional so a
   *  test double only needs generateJson. */
  generateJsonMetered?(prompt: ModelPrompt): Promise<MeteredResult>;
}

export interface MeteredResult {
  data: unknown;
  model: string;
  usage: TokenUsage | null;
  /** Whether the call was served by a billed account; absent = the deployment's default. */
  billing?: "free" | "paid";
}

/**
 * Hard cap on output tokens per call (Gemini 2.5 counts thinking tokens inside it, hence the
 * headroom over the ~1,200 a listing actually needs), sent to the provider. It is what makes the cost
 * reservation (AI_PROCESSING_CEILING in @ai-ec/core) a real ceiling rather than a guess.
 */
export const MAX_OUTPUT_TOKENS = 8192;

export interface MeteredCall {
  model: string;
  usage: TokenUsage | null;
  billing?: "free" | "paid";
}

/**
 * Wraps a client so every call made through it is recorded. Create one per AI product
 * processing (never share across jobs) and read `calls` afterwards to settle the cost.
 */
export function meterModelClient(inner: AIModelClient): { client: AIModelClient; calls: MeteredCall[] } {
  const calls: MeteredCall[] = [];
  const client: AIModelClient = {
    async generateJson(prompt) {
      if (!inner.generateJsonMetered) {
        const data = await inner.generateJson(prompt);
        calls.push({ model: "unknown", usage: null });
        return data;
      }
      const r = await inner.generateJsonMetered(prompt);
      calls.push({ model: r.model, usage: r.usage, ...(r.billing ? { billing: r.billing } : {}) });
      return r.data;
    },
  };
  return { client, calls };
}

class ModelResponseParseError extends Error {
  constructor() {
    // A model response can contain seller addresses, order/customer PII,
    // API tokens or attacker-controlled instructions. Error strings are
    // routinely persisted into sync_errors and CloudWatch: never echo it.
    super("Model response was not valid JSON");
    this.name = "ModelResponseParseError";
  }
}

export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(json)?/i, "").replace(/```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new ModelResponseParseError();
  }
}

export interface OpenAIModelClientConfig {
  apiKey: string;
  model?: string;
  baseUrl?: string;
}

/** Uses OpenAI's Chat Completions API with JSON mode. */
export class OpenAIModelClient implements AIModelClient {
  constructor(private readonly config: OpenAIModelClientConfig) {}

  get model(): string {
    return this.config.model ?? "gpt-4o-mini";
  }

  async generateJson(prompt: ModelPrompt): Promise<unknown> {
    return (await this.generateJsonMetered(prompt)).data;
  }

  async generateJsonMetered(prompt: ModelPrompt): Promise<MeteredResult> {
    // Photo analysis is built on Gemini only; refuse rather than silently drop the
    // photos and let the model guess from text alone.
    if (prompt.images && prompt.images.length > 0) {
      throw new Error("OpenAIModelClient does not support image prompts; use AI_PROVIDER=gemini");
    }
    const res = await fetch(`${this.config.baseUrl ?? "https://api.openai.com"}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        response_format: { type: "json_object" },
        temperature: 0.2,
        max_tokens: MAX_OUTPUT_TOKENS,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
      }),
    });
    if (!res.ok) {
      // Provider error bodies can include prompts/customer content or secrets.
      // Preserve only the HTTP status needed for controlled retry policy.
      throw new Error(`OpenAI API error ${res.status}`);
    }
    const json = (await res.json()) as {
      choices: Array<{ message: { content: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = json.choices[0]?.message.content;
    if (!content) throw new Error("OpenAI response contained no message content");
    const usage =
      json.usage?.prompt_tokens !== undefined && json.usage.completion_tokens !== undefined
        ? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens }
        : null;
    return { data: parseModelJson(content), model: this.model, usage };
  }
}

/** Keys created from late 2026 get 404 from the 2.5 models ("no longer available to new
 *  users"); 3.1 Flash-Lite is the cheapest model such a key can call (checked 2026-12-19). */
export const GEMINI_DEFAULT_MODEL = "gemini-3.1-flash-lite";

export interface GeminiModelClientConfig {
  apiKey: string;
  model?: string;
}

/** Uses Google's Gemini API (generateContent) -- the new default, replacing Amazon
 *  Bedrock as part of the move off AWS. Chosen over keeping Bedrock as the default
 *  specifically because Gemini has a genuine free tier; OpenAI stays available as an
 *  explicit opt-in (AI_PROVIDER=openai) for anyone who'd rather keep using it. */
export class GeminiModelClient implements AIModelClient {
  constructor(private readonly config: GeminiModelClientConfig) {}

  get model(): string {
    return this.config.model ?? GEMINI_DEFAULT_MODEL;
  }

  async generateJson(prompt: ModelPrompt): Promise<unknown> {
    return (await this.generateJsonMetered(prompt)).data;
  }

  async generateJsonMetered(prompt: ModelPrompt): Promise<MeteredResult> {
    const model = this.model;
    // Images go first so the instruction text that follows can refer to them.
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
      ...(prompt.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: toBase64(img.data) } })),
      { text: prompt.user },
    ];
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        // The key travels in a header, not the URL, so it never lands in access logs
        // or error messages that echo the request URL.
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.config.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: prompt.system }] },
          contents: [{ role: "user", parts }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: MAX_OUTPUT_TOKENS },
        }),
      },
    );
    if (!res.ok) {
      // Provider error bodies can include prompts/customer content or secrets.
      // Preserve only the HTTP status needed for controlled retry policy.
      throw new Error(`Gemini API error ${res.status}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    };
    // A reply can arrive split over several parts, and thought summaries (when a
    // model includes them) are separate parts that must not be parsed as the answer.
    const text = (json.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("");
    if (!text) throw new Error("Gemini response contained no text content");
    const u = json.usageMetadata;
    // Thinking tokens are billed as output on 2.5 models, so they count toward the cost.
    const usage =
      u?.promptTokenCount !== undefined && u.candidatesTokenCount !== undefined
        ? { inputTokens: u.promptTokenCount, outputTokens: u.candidatesTokenCount + (u.thoughtsTokenCount ?? 0) }
        : null;
    return { data: parseModelJson(text), model, usage };
  }
}

/** Base64 without Node's Buffer, so it runs unchanged on Cloudflare Workers. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** The provider refused for quota: "minute" or "day" when its answer says which. */
export class ModelRateLimitError extends Error {
  constructor(
    readonly model: string,
    readonly scope: "minute" | "day" | "unknown",
  ) {
    super(`${model} rate limited (${scope})`);
    this.name = "ModelRateLimitError";
  }
}

/** The provider is temporarily overloaded (503) or unreachable; another model may answer. */
export class ModelUnavailableError extends Error {
  constructor(
    readonly model: string,
    readonly status: number | null,
  ) {
    super(`${model} unavailable${status ? ` (${status})` : ""}`);
    this.name = "ModelUnavailableError";
  }
}

/** Reads only the quota name out of a 429 body; the body itself is never kept or logged. */
export function rateLimitScope(body: string): "minute" | "day" | "unknown" {
  if (/PerDay/i.test(body)) return "day";
  if (/PerMinute/i.test(body)) return "minute";
  return "unknown";
}

export interface GeminiCompatClientConfig {
  apiKey: string;
  model: string;
  billing: "free" | "paid";
  fetchImpl?: typeof fetch;
}

/**
 * Any model of the Gemini API (Gemini and Gemma alike) through Google's OpenAI-compatible
 * endpoint (aistudio.google.com/docs/openai), which takes the key as "Authorization: Bearer"
 * and photos as data URLs. One client per model; the router picks which one to call.
 * This is the path tested against the real API (2026-12-19) for Gemini 3.1/3.5 Flash-Lite
 * and Gemma 4 with photos and JSON output.
 */
export class GeminiCompatClient implements AIModelClient {
  constructor(private readonly config: GeminiCompatClientConfig) {}

  get model(): string {
    return this.config.model;
  }

  async generateJson(prompt: ModelPrompt): Promise<unknown> {
    return (await this.generateJsonMetered(prompt)).data;
  }

  async generateJsonMetered(prompt: ModelPrompt): Promise<MeteredResult> {
    const { model } = this.config;
    const images = prompt.images ?? [];
    const userContent =
      images.length === 0
        ? prompt.user
        : [
            ...images.map((img) => ({ type: "image_url", image_url: { url: `data:${img.mimeType};base64,${toBase64(img.data)}` } })),
            { type: "text", text: prompt.user },
          ];
    let res: Response;
    try {
      res = await (this.config.fetchImpl ?? fetch)("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: MAX_OUTPUT_TOKENS,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: userContent },
          ],
        }),
      });
    } catch {
      throw new ModelUnavailableError(model, null);
    }
    if (res.status === 429) throw new ModelRateLimitError(model, rateLimitScope(await res.text().catch(() => "")));
    if (res.status === 503 || res.status === 500 || res.status === 504) throw new ModelUnavailableError(model, res.status);
    // Status only: provider error bodies can echo prompts or customer content.
    if (!res.ok) throw new Error(`Gemini API error ${res.status}`);
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = json.choices?.[0]?.message?.content;
    if (!content) throw new Error("Gemini response contained no message content");
    const usage =
      json.usage?.prompt_tokens !== undefined && json.usage.completion_tokens !== undefined
        ? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens }
        : null;
    return { data: parseModelJson(content), model, usage, billing: this.config.billing };
  }
}

export type AIProvider = "openai" | "gemini";

export function createAIModelClient(env: {
  AI_PROVIDER?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}): AIModelClient {
  const provider = (env.AI_PROVIDER as AIProvider | undefined) ?? "gemini";
  if (provider === "openai") {
    if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is required when AI_PROVIDER=openai");
    return new OpenAIModelClient({ apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODEL });
  }
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required when AI_PROVIDER=gemini (the default)");
  return new GeminiModelClient({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL });
}
