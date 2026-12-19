// Compares Gemini models on the photo listing draft: the same photos and notes go to each
// model, and this prints what each one wrote, how long it took, its token use, and what
// that use would cost on the paid tier. On a free-tier key nothing is charged; the cost
// column is what the same call would cost once a paid project serves paying customers.
//
// Run:
//   pnpm --filter @ai-ec/core build && pnpm --filter @ai-ec/ai build
//   GEMINI_API_KEY=... node scripts/photo-ai-eval.mjs <photo-dir> [--notes "..."] [--models a,b]
// In a cloud session whose network adds the key itself, leave GEMINI_API_KEY unset:
//   --auth bearer (default when GEMINI_API_KEY is unset): Gemini's OpenAI-compatible endpoint,
//     which takes the key as "Authorization: Bearer" (the form a session can save the key in).
//   --auth header: the native endpoint with x-goog-api-key, as production uses.
// Node's fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set; without it the request
// skips the proxy, no key is added, and Gemini answers 400 "Please pass a valid API key".
// gemini-2.5-flash and gemini-2.5-flash-lite answer 404 for keys created after their cutoff
// ("no longer available to new users"); GET /v1beta/openai/models lists what a key can use.
// Both run the same model; only the request wrapper differs.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  analyzeProductPhotos,
  buildPhotoAnalysisPrompt,
  checkPhotoAnalysis,
  GeminiModelClient,
  meterModelClient,
  toBase64,
} from "../packages/ai/dist/index.js";

// USD per 1M tokens on the paid tier, from Google's pricing page, checked 2026-12-18.
// A model missing here prints its cost as unknown rather than a guess.
const PAID_PRICE_USD = {
  "gemini-2.5-flash-lite": { in: 0.1, out: 0.4 },
  "gemini-3.1-flash-lite": { in: 0.25, out: 1.5 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5 },
  "gemini-3-flash-preview": { in: 0.5, out: 3.0 },
};
const USD_JPY = 160; // the platform's DEFAULT_USD_JPY; for a rough yen figure only

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
if (!dir) {
  console.error("usage: node scripts/photo-ai-eval.mjs <photo-dir> [--notes text] [--models m1,m2]");
  process.exit(2);
}
const models = (opt("models") ?? "gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-3.5-flash").split(",");
const photos = readdirSync(dir)
  .filter((f) => /\.(jpe?g|png|gif|webp)$/i.test(f))
  .sort()
  .map((f) => new Uint8Array(readFileSync(join(dir, f))));
const apiKey = process.env.GEMINI_API_KEY ?? "injected-by-network-proxy";
const auth = opt("auth") ?? (process.env.GEMINI_API_KEY ? "header" : "bearer");

/** One call through the OpenAI-compatible endpoint; returns the same shape as analyzeProductPhotos. */
async function analyzeViaOpenAiCompat(model, input) {
  const { prompt, skippedPhotos, overLimit } = buildPhotoAnalysisPrompt(input);
  if (prompt.images.length === 0) throw new Error("No photo in a supported format to analyze");
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: prompt.system },
        {
          role: "user",
          content: [
            ...prompt.images.map((img) => ({ type: "image_url", image_url: { url: `data:${img.mimeType};base64,${toBase64(img.data)}` } })),
            { type: "text", text: prompt.user },
          ],
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Gemini (OpenAI-compatible) error ${res.status}: ${(await res.text()).slice(0, 400)}`);
  const json = await res.json();
  const text = json.choices?.[0]?.message?.content ?? "";
  const raw = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  const usage = json.usage ? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens } : null;
  return { draft: checkPhotoAnalysis(raw, input), skippedPhotos, overLimit, usage };
}

for (const model of models) {
  const metered = meterModelClient(new GeminiModelClient({ apiKey, model }));
  const started = Date.now();
  const input = { photos, sellerNotes: opt("notes") };
  try {
    const r = auth === "bearer" ? await analyzeViaOpenAiCompat(model, input) : await analyzeProductPhotos(metered.client, input);
    const { draft, skippedPhotos, overLimit } = r;
    const ms = Date.now() - started;
    const usage = auth === "bearer" ? r.usage : metered.calls[0]?.usage;
    const price = PAID_PRICE_USD[model];
    const usd = usage && price ? (usage.inputTokens * price.in + usage.outputTokens * price.out) / 1e6 : null;
    console.log(`\n===== ${model}: ${ms} ms, tokens in ${usage?.inputTokens ?? "?"} / out ${usage?.outputTokens ?? "?"}, ` +
      `paid-tier cost ${usd === null ? "unknown" : `$${usd.toFixed(5)} (about ¥${(usd * USD_JPY).toFixed(2)})`}` +
      `${skippedPhotos || overLimit ? `, photos not sent: ${skippedPhotos} unreadable, ${overLimit} over the limit` : ""}`);
    console.log(JSON.stringify(draft, null, 2));
  } catch (err) {
    console.log(`\n===== ${model}: FAILED after ${Date.now() - started} ms: ${err instanceof Error ? err.message : String(err)}`);
  }
}
