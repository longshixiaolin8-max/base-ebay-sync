// Prints the reverse-capacity tables in docs/commerce-os/CAPACITY.md from the model in
// packages/core/src/capacity-model.ts. Run: pnpm --filter @ai-ec/core build && node scripts/capacity-report.mjs
import { FREE_TIER_LIMITS, DEFAULT_SAFETY_FRACTION, DEFAULT_COST_COEFFICIENTS, maxTenants, dailyLoad, utilization, monthlyRevenueJpy } from "../packages/core/dist/index.js";

const mixes = { "Standard 100%": { standard: 1 }, "Standard 70%・Pro 30%": { standard: 0.7, pro: 0.3 }, "Standard 50%・Pro 50%": { standard: 0.5, pro: 0.5 }, "Pro 100%": { pro: 1 } };
const workload = (n) => ({ newProductsPerDay: n, changeEventsPerDay: 20, ordersPerDay: 10, imagesPerProduct: 5 });
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const yen = (x) => `¥${Math.round(x).toLocaleString("ja-JP")}`;

console.log(`Safety budget: ${DEFAULT_SAFETY_FRACTION * 100}% of ${JSON.stringify(FREE_TIER_LIMITS)}\n`);

console.log("## A. Max tenants by strategy and interval (Standard 100%, 50 products/day, 20 changes, 10 orders)\n");
console.log("| interval | naive | batched | adaptive | binding (adaptive) |\n|---|---|---|---|---|");
for (const interval of [1, 3, 5, 10, 30]) {
  const r = (strategy) => maxTenants({ workload: workload(50), syncIntervalMinutes: interval, strategy }, { standard: 1 });
  const a = r("adaptive");
  console.log(`| ${interval}min | ${r("naive").maxTenants} | ${r("batched").maxTenants} | ${a.maxTenants} | ${a.binding} |`);
}

console.log("\n## B. Max tenants by registrations/day and plan mix (adaptive, 5min)\n");
console.log("| products/day | " + Object.keys(mixes).join(" | ") + " |\n|---|" + Object.keys(mixes).map(() => "---").join("|") + "|");
for (const n of [10, 20, 50, 100, 200]) {
  const cells = Object.values(mixes).map((share) => {
    const r = maxTenants({ workload: workload(n), syncIntervalMinutes: 5, strategy: "adaptive" }, share);
    return `${r.maxTenants} (${r.binding})`;
  });
  console.log(`| ${n} | ${cells.join(" | ")} |`);
}

console.log("\n## C. Utilization at fixed tenant counts (Standard 70%/Pro 30%, 50/day, adaptive 5min)\n");
console.log("| tenants | queue ops | worker req | D1 read | D1 write | within 70%? | MRR (tax incl.) |\n|---|---|---|---|---|---|---|");
for (const t of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) {
  const tenants = { standard: t * 0.7, pro: t * 0.3 };
  const u = utilization(dailyLoad({ tenants, workload: workload(50), syncIntervalMinutes: 5, strategy: "adaptive" }));
  console.log(`| ${t} | ${pct(u.utilization.queueOperations)} | ${pct(u.utilization.workerRequests)} | ${pct(u.utilization.d1RowsRead)} | ${pct(u.utilization.d1RowsWritten)} | ${u.withinSafetyBudget ? "yes" : "NO"} | ${yen(monthlyRevenueJpy(tenants))} |`);
}

console.log("\n## D. Minimum target: 1 Standard + 1 Pro, 50/day each, 5min\n");
for (const strategy of ["naive", "batched", "adaptive"]) {
  const load = dailyLoad({ tenants: { standard: 1, pro: 1 }, workload: workload(50), syncIntervalMinutes: 5, strategy });
  const u = utilization(load);
  console.log(`- ${strategy}: queue ${load.queueOperations}/day (${pct(u.utilization.queueOperations)}), worker req ${load.workerRequests} (${pct(u.utilization.workerRequests)}), D1 write ${load.d1RowsWritten} (${pct(u.utilization.d1RowsWritten)}), storage +${(load.storageBytesAdded / 1024 / 1024).toFixed(2)}MB/day → ${(FREE_TIER_LIMITS.d1StorageBytes * DEFAULT_SAFETY_FRACTION / load.storageBytesAdded / 365).toFixed(1)} years to 70% of D1 storage; MRR ${yen(monthlyRevenueJpy({ standard: 1, pro: 1 }))}`);
}

console.log("\n## E. Packing work items per queue message (Standard 70%/Pro 30%, 50/day, adaptive 5min)\n");
console.log("| items/message | max tenants | binding | MRR at max (tax incl.) |\n|---|---|---|---|");
for (const k of [1, 5, 10, 25]) {
  const r = maxTenants({ workload: workload(50), syncIntervalMinutes: 5, strategy: "adaptive" }, { standard: 0.7, pro: 0.3 }, undefined, undefined, { ...DEFAULT_COST_COEFFICIENTS, workItemsPerMessage: k });
  console.log(`| ${k} | ${r.maxTenants} | ${r.binding} | ${yen(monthlyRevenueJpy({ standard: Math.floor(r.maxTenants * 0.7), pro: r.maxTenants - Math.floor(r.maxTenants * 0.7) }))} |`);
}
