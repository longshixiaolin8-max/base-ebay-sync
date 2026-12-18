// Compares Gemini models on the photo listing draft: the same photos and notes go to each
// model, and this prints what each one wrote, how long it took, its token use, and what
// that use would cost on the paid tier. On a free-tier key nothing is charged; the cost
// column is what the same call would cost once a paid project serves paying customers.
//
// Run:
//   pnpm --filter @ai-ec/core build && pnpm --filter @ai-ec/ai build
//   GEMINI_API_KEY=... node scripts/photo-ai-eval.mjs <photo-dir> [--notes "..."] [--models a,b]
// In a session whose network adds the key itself (an x-goog-api-key network secret for
// generativelanguage.googleapis.com), GEMINI_API_KEY can be left unset.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeProductPhotos, GeminiModelClient, meterModelClient } from "../packages/ai/dist/index.js";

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
const models = (opt("models") ?? "gemini-2.5-flash-lite,gemini-3.1-flash-lite,gemini-2.5-flash").split(",");
const photos = readdirSync(dir)
  .filter((f) => /\.(jpe?g|png|gif|webp)$/i.test(f))
  .sort()
  .map((f) => new Uint8Array(readFileSync(join(dir, f))));
const apiKey = process.env.GEMINI_API_KEY ?? "injected-by-network-proxy";

for (const model of models) {
  const metered = meterModelClient(new GeminiModelClient({ apiKey, model }));
  const started = Date.now();
  try {
    const { draft, skippedPhotos, overLimit } = await analyzeProductPhotos(metered.client, { photos, sellerNotes: opt("notes") });
    const ms = Date.now() - started;
    const usage = metered.calls[0]?.usage;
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
