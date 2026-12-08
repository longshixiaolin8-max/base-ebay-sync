/** Minimal provider abstraction so the generation pipeline doesn't care whether the
 *  configured backend is OpenAI or Google Gemini. */
import type { TokenUsage } from "@ai-ec/core";

export interface AIModelClient {
  /** Sends system+user prompts, returns the raw parsed JSON the model produced. */
  generateJson(prompt: { system: string; user: string }): Promise<unknown>;
  /** Same call, also reporting which model answered and the tokens it billed (null when the
   *  provider's response omitted usage). Implemented by the built-in clients; optional so a
   *  test double only needs generateJson. */
  generateJsonMetered?(prompt: { system: string; user: string }): Promise<MeteredResult>;
}

export interface MeteredResult {
  data: unknown;
  model: string;
  usage: TokenUsage | null;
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
      calls.push({ model: r.model, usage: r.usage });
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

  async generateJson(prompt: { system: string; user: string }): Promise<unknown> {
    return (await this.generateJsonMetered(prompt)).data;
  }

  async generateJsonMetered(prompt: { system: string; user: string }): Promise<MeteredResult> {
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
    return this.config.model ?? "gemini-2.5-flash";
  }

  async generateJson(prompt: { system: string; user: string }): Promise<unknown> {
    return (await this.generateJsonMetered(prompt)).data;
  }

  async generateJsonMetered(prompt: { system: string; user: string }): Promise<MeteredResult> {
    const model = this.model;
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.config.apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: prompt.system }] },
          contents: [{ role: "user", parts: [{ text: prompt.user }] }],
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
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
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
