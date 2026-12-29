// Prints the V12 unit-economics and Supabase-stack capacity tables saved in
// docs/commerce-os/ECONOMICS.md. Every number is a model estimate built on unverified prices
// (packages/core/src/provider-pricing.ts) except the row sizes, which were measured.
// Run: pnpm --filter @ai-ec/core build && node scripts/economics-report.mjs
import * as c from "../packages/core/dist/index.js";

const yen = (x) => (Number.isFinite(x) ? `¥${Math.round(x).toLocaleString("ja-JP")}` : "∞");
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const mb = (b) => `${(b / 1024 ** 2).toFixed(0)}MB`;

console.log(`AI cost per processing (V12 §14 mix): ¥${c.aiCostPerProcessingJpy().toFixed(3)}`);
console.log(`Paid-tier base fee (Workers Paid + Supabase Pro): ${yen(c.paidInfraBaseJpyPerMonth())}/month at ¥${c.DEFAULT_USD_JPY.value}/USD\n`);

console.log("## E1. Per plan at maximum use (one subscription, per month)\n");
console.log("| plan | price (incl. tax) | consumption tax | Stripe fee | AI cost (all processings) | AI budget | budget covers? | photos (all 1.5 MB) | contribution | margin (ex. tax) | break-even vs paid infra |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const plan of c.PLAN_IDS) {
  const e = c.planEconomicsAtMaxUse(plan);
  const p = c.PLAN_CATALOG[plan];
  const be = plan === "free" ? "—" : `${c.breakEvenSubscriptions(plan)}契約`;
  console.log(`| ${plan} | ${yen(e.grossJpy)} | ${yen(e.consumptionTaxJpy)} | ${yen(e.stripeFeeJpy)} | ${yen(e.aiCostUncappedJpy)} | ${yen(p.aiCostBudgetJpyPerMonth)} | ${e.budgetCoversAllowance ? "yes" : "NO"} | ${yen(e.photoCostJpy)} | ${yen(e.contributionJpy)} | ${pct(e.contributionMargin)} | ${be} |`);
}

console.log("\n## E2. Stress: the same plans when AI gets more expensive\n");
console.log("| scenario | AI ¥/processing | Standard processings in budget | Pro | Business | Standard contribution |");
console.log("|---|---|---|---|---|---|");
const scenarios = {
  "baseline (¥160/USD, 35% high model)": {},
  "weak yen ¥200/USD": { usdJpy: 200 },
  "high model share 70%": { highModelShare: 0.7 },
  "all high model": { highModelShare: 1 },
  "tokens ×2": { tokensPerProcessing: { inputTokens: 5000, outputTokens: 2400 } },
};
for (const [name, o] of Object.entries(scenarios)) {
  const a = { ...c.DEFAULT_AI_WORKLOAD, ...o };
  const s = c.planEconomicsAtMaxUse("standard", a);
  const cap = (plan) => {
    const e = c.planEconomicsAtMaxUse(plan, a);
    return `${Math.min(e.processingsWithinBudget, c.PLAN_CATALOG[plan].maxAiGenerationsPerMonth).toLocaleString()} / ${c.PLAN_CATALOG[plan].maxAiGenerationsPerMonth.toLocaleString()}`;
  };
  console.log(`| ${name} | ¥${c.aiCostPerProcessingJpy(a).toFixed(3)} | ${cap("standard")} | ${cap("pro")} | ${cap("business")} | ${yen(s.contributionJpy)} |`);
}

const free = c.supabaseStackFreeLimits(c.PLATFORM_FREE_TIER);
const paid = c.supabaseStackPaidLimits(c.PLATFORM_PAID_TIER);
const w = { newProductsPerDay: 50, changeEventsPerDay: 20, ordersPerDay: 10, imagesPerProduct: 5 };
const base = { workload: w, syncIntervalMinutes: 5, strategy: "adaptive" };

console.log("\n## F1. Max contracts on the Supabase stack (70% safety, every contract at its product limit, 12 months of history)\n");
console.log("| mix | free tier | binding | paid base tier | binding |\n|---|---|---|---|---|");
const mixes = { "Standard 100%": { standard: 1 }, "Standard 70%/Pro 30%": { standard: 0.7, pro: 0.3 }, "Pro 100%": { pro: 1 }, "Business 100%": { business: 1 } };
for (const [name, mix] of Object.entries(mixes)) {
  const f = c.maxTenantsSupabase(base, mix, free);
  const p = c.maxTenantsSupabase(base, mix, paid);
  console.log(`| ${name} | ${f.maxTenants} | ${f.binding} | ${p.maxTenants} | ${p.binding} |`);
}

console.log("\n## F2. Contract-count grid (Standard 70%/Pro 30%): which tier fits, and the money\n");
console.log("| contracts | managed products (peak) | DB (peak) | busiest free resource | fits free? | fits paid base? | MRR (incl. tax) | contribution at max use (free infra) | (paid infra) |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const n of [0, 1, 2, 5, 10, 20, 50, 100, 500, 1000, 5000, 10000]) {
  const tenants = { standard: n * 0.7, pro: n * 0.3 };
  const uf = c.supabaseUtilization({ ...base, tenants }, free);
  const up = c.supabaseUtilization({ ...base, tenants }, paid);
  const pf = c.portfolioAtMaxUse(tenants, false);
  const pp = c.portfolioAtMaxUse(tenants, true);
  console.log(`| ${n} | ${Math.round(c.peakManagedProducts(tenants)).toLocaleString()} | ${mb(uf.peakDbBytes)} | ${uf.binding} ${pct(uf.utilization[uf.binding])} | ${uf.withinSafetyBudget ? "yes" : "no"} | ${up.withinSafetyBudget ? "yes" : `no (${up.binding} ${pct(up.utilization[up.binding])})`} | ${yen(pf.grossJpy)} | ${yen(pf.operatingContributionJpy)} | ${yen(pp.operatingContributionJpy)} |`);
}

console.log("\n## F3. System-wide managed products -> database size (6,300 B/product measured upper bound)\n");
console.log("| managed products | DB bytes | vs free 500MB | vs Pro 8GB |\n|---|---|---|---|");
for (const products of [1_000, 10_000, 100_000, 1_000_000, 10_000_000]) {
  const bytes = products * c.DEFAULT_COST_COEFFICIENTS.bytesPerProduct;
  console.log(`| ${products.toLocaleString()} | ${mb(bytes)} | ${pct(bytes / free.dbBytes)} | ${pct(bytes / paid.dbBytes)} |`);
}

console.log("\n## F4. Daily automatic listings -> AI cost and queue operations (one queue message per item)\n");
console.log("| listings/day | AI cost/month | queue ops/day (×3 per message) | vs free 10k/day | vs paid ~33k/day |\n|---|---|---|---|---|");
for (const perDay of [100, 1_000, 10_000, 100_000, 1_000_000]) {
  const ops = perDay * c.DEFAULT_COST_COEFFICIENTS.queueOpsPerJob;
  console.log(`| ${perDay.toLocaleString()} | ${yen(perDay * 30 * c.aiCostPerProcessingJpy())} | ${ops.toLocaleString()} | ${pct(ops / free.queueOperationsPerDay)} | ${pct(ops / paid.queueOperationsPerDay)} |`);
}
