// V14.4 listing benchmark: the rule-based engine vs the AI-required pipeline it replaces, on
// tests/listing-bench/corpus.json. Offline and free: no AI provider and no eBay call is made.
//
//   node tests/listing-bench/bench.mjs [--json out.json]     (after `pnpm -r run build`)
//
// What is measured here: per product, whether the rules alone produce a complete draft, which
// gaps remain, whether AI could close them or the merchant must, whether the draft passes the
// merchant's auto-publish conditions, and the rule engine's own CPU time. What is NOT measured
// (no live eBay / AI here): eBay's per-category required aspects (checked live at runtime --
// they can move a "rules" product to AI or review), AI output quality and AI latency.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const core = await import(`${ROOT}/packages/core/dist/index.js`);
const { buildGenerationPrompt } = await import(`${ROOT}/packages/ai/dist/index.js`);

const { products } = JSON.parse(readFileSync(resolve(HERE, "corpus.json"), "utf8"));
const args = process.argv.slice(2);
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;

const POLICY = { enabled: true, acknowledgedListingFees: true, minPriceJpy: null, maxPriceJpy: null, maxPerDay: 50, allowSellerStatedBrands: false };

/** Stands in for eBay's Taxonomy API: returns one suggestion of exactly the matched type (and
 *  department), i.e. assumes eBay recognises the item type -- the rule then still has to
 *  accept it. Required aspects: Brand only (filled by eBay's own "Unbranded" placeholder). */
function simulatedCategory(analysis) {
  const m = analysis.category;
  if (!m?.ok) return null;
  const dept = m.department ? `${m.department === "Men" ? "Men" : "Women"} > ${m.department}'s Clothing` : "Jewelry & Watches";
  const suggestion = { ebayCategoryId: `sim-${m.rule.id}`, label: m.rule.phrases[0], path: `Simulated > ${dept}` };
  const picked = core.pickSuggestedCategory(m, [suggestion]);
  return picked ? { ebayCategoryId: picked.ebayCategoryId, label: picked.label } : null;
}

const rows = [];
for (const p of products) {
  const source = { titleJa: p.titleJa, descriptionJa: p.descriptionJa, brand: p.brand, material: p.material, sizeLabel: p.sizeLabel, priceJpy: p.priceJpy, imageCount: p.imageCount };
  const t0 = performance.now();
  const N = 200;
  let analysis;
  for (let i = 0; i < N; i++) analysis = core.analyzeProduct(source);
  const ruleUs = ((performance.now() - t0) / N) * 1000;
  const category = analysis.gaps.length === 0 ? simulatedCategory(analysis) : null;
  const result = core.assembleRuleListing(source, analysis, category, category ? ["Brand"] : null);
  let outcome;
  let autoPublish = null;
  if (result.ok) {
    outcome = "rules";
    const d = core.evaluateAutoPublish(POLICY, { product: { priceJpy: p.priceJpy, title: p.titleJa, descriptionJa: p.descriptionJa, brand: p.brand }, draft: result.listing });
    autoPublish = d.publish ? "publish" : d.reasons.join("+");
  } else {
    outcome = result.gaps.every((g) => core.AI_RESOLVABLE_GAPS.has(g)) ? "ai" : "hold";
  }
  // V16: an "ai" product whose only gaps are untranslated words gets a phrase-translation
  // call instead of a full AI draft -- only when the words already known complete the rules
  // (the same pre-check as ai-generate-worker); otherwise the full AI draft, as before V16.
  let translation = null;
  if (outcome === "ai" && core.isTranslationOnly(result.gaps)) {
    const untranslated = [...core.translateJa(source.titleJa).untranslated];
    const brand = source.brand?.normalize("NFKC").trim();
    if (brand && !/^[\x20-\x7e]+$/.test(brand)) untranslated.push(...core.translateJa(brand).untranslated);
    const phrases = core.translationPhrases(untranslated);
    translation = { phrases: phrases?.length ?? untranslated.length, completes: Boolean(phrases) && core.rulesCompleteOnceTranslated(source, phrases) };
  }
  const prompt = buildGenerationPrompt({ ...source });
  rows.push({
    id: p.id,
    real: Boolean(p.real),
    title: p.titleJa,
    outcome,
    gaps: result.ok ? [] : result.gaps,
    titleEn: result.ok ? result.listing.titleEn : analysis.titleEn,
    condition: result.ok ? result.listing.condition : null,
    category: result.ok ? result.listing.categoryCandidates[0].ebayCategoryId : null,
    autoPublish,
    translation,
    ruleUs: Math.round(ruleUs * 10) / 10,
    promptChars: prompt.system.length + prompt.user.length,
  });
}

const n = rows.length;
const count = (f) => rows.filter(f).length;
const rules = count((r) => r.outcome === "rules");
const ai = count((r) => r.outcome === "ai");
const hold = count((r) => r.outcome === "hold");
const autoOk = count((r) => r.autoPublish === "publish");
const ruleUs = rows.map((r) => r.ruleUs).sort((a, b) => a - b);
const p50 = ruleUs[Math.floor(n * 0.5)];
const p95 = ruleUs[Math.min(n - 1, Math.floor(n * 0.95))];
const gapCounts = {};
for (const r of rows) for (const g of r.gaps) gapCounts[g] = (gapCounts[g] ?? 0) + 1;
const holdReasons = {};
for (const r of rows.filter((x) => x.autoPublish && x.autoPublish !== "publish")) for (const g of r.autoPublish.split("+")) holdReasons[g] = (holdReasons[g] ?? 0) + 1;

// Cost per AI call at the platform's reservation ceiling (8,000 in / 8,192 out tokens) -- an
// upper bound; a real listing call uses less. Rule drafts cost 0 AI yen.
const ceiling = core.AI_PROCESSING_CEILING;
const costFlash = core.aiCallCostMilliJpy("gemini-2.5-flash", ceiling) / 1000;
const costLite = core.aiCallCostMilliJpy("gemini-2.5-flash-lite", ceiling) / 1000;
const pct = (x) => `${Math.round((x / n) * 1000) / 10}%`;
const yen = (x) => `¥${(Math.round(x * 100) / 100).toLocaleString("en-US")}`;

// V16: phrase translation instead of a full AI draft.
const trOnly = count((r) => r.translation);
const trDone = count((r) => r.translation?.completes);
const costTrFlash = core.aiCallCostMilliJpy("gemini-2.5-flash", core.AI_TRANSLATION_CEILING) / 1000;
const v16Yen = trDone * costTrFlash + (ai - trDone) * costFlash;

const summary = {
  products: n,
  before: { aiCalls: n, draftsWithoutAiKey: 0, aiUpperBoundYenFlash: n * costFlash, aiUpperBoundYenLite: n * costLite },
  after: { rules, ai, hold, aiCalls: ai, autoPublishable: autoOk, aiUpperBoundYenFlash: ai * costFlash, aiUpperBoundYenLite: ai * costLite, ruleUsP50: p50, ruleUsP95: p95 },
  v16: { translationOnly: trOnly, completedByTranslation: trDone, fullAiCalls: ai - trDone, costPerTranslationYenFlash: costTrFlash, aiUpperBoundYenFlash: v16Yen },
  gapCounts,
  autoPublishHoldReasons: holdReasons,
};

console.log(`## V14.4 出品エンジン比較（${n}商品, うち実商品 ${count((r) => r.real)}）\n`);
console.log("| 指標 | 従来（AI必須） | V14.4（ルール主体・AI補助） |");
console.log("|---|---|---|");
console.log(`| AI呼び出し | ${n} (100%) | ${ai} (${pct(ai)}) |`);
console.log(`| AIなしで下書き完成 | 0 (0%) — AIキー未設定の本番では全件停止 | ${rules} (${pct(rules)}) |`);
console.log(`| AIで補完（キーと利用枠がある場合） | ${n} | ${ai} (${pct(ai)}) |`);
console.log(`| 確認待ち（推測せず保留） | 0（AIが uncertain のまま下書き化） | ${hold} (${pct(hold)}) |`);
console.log(`| 自動出品の事前条件を満たす下書き（AIなし） | 0 | ${autoOk} (${pct(autoOk)}) |`);
console.log(`| AI原価 上限（gemini-2.5-flash, 1回 ${yen(costFlash)}） | ${yen(n * costFlash)} | ${yen(ai * costFlash)} |`);
console.log(`| AI原価 上限（gemini-2.5-flash-lite, 1回 ${yen(costLite)}） | ${yen(n * costLite)} | ${yen(ai * costLite)} |`);
console.log(`| V16: 語句の翻訳だけで下書き完成（1回 上限 ${yen(costTrFlash)}, flash） | — | ${trDone} / ${trOnly}（翻訳だけが不足の商品。残り ${trOnly - trDone} 件はカテゴリ対応表になく、翻訳を試さず全文AIへ） |`);
console.log(`| V16: 全文のAI生成 | ${n} | ${ai - trDone} (${pct(ai - trDone)}) |`);
console.log(`| V16: AI原価 上限（flash） | ${yen(n * costFlash)} | ${yen(v16Yen)} |`);
console.log(`| 下書き作成の処理時間（ルール部分, CPU） | 未計測（AI応答待ち、外部API） | p50 ${p50}µs / p95 ${p95}µs |`);
console.log("");
console.log("残った理由（件数）:", JSON.stringify(gapCounts));
console.log("ルール下書きの自動出品保留理由:", JSON.stringify(holdReasons));
console.log("");
console.log("| ID | 商品名 | 結果 | 英語タイトル | 状態 | 残った理由 / 自動出品 |");
console.log("|---|---|---|---|---|---|");
for (const r of rows) {
  console.log(`| ${r.id}${r.real ? "（実）" : ""} | ${r.title} | ${r.outcome} | ${r.titleEn ?? "—"} | ${r.condition ?? "—"} | ${r.gaps.join(", ") || r.autoPublish || ""} |`);
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ summary, rows }, null, 2));
