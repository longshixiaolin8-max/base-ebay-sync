/**
 * Turns the JSON results of run.sh into the comparison tables of STATE.md.
 *   node report.mjs <out-dir> before pr87 v142
 *
 * Per day: the measured hour x 24, except inventory-diff-check (every 6 hours) x 4. Worker
 * requests per day add, to the production-measured fixed load F (one call per route and tick,
 * 10,253/day on 2026-12-15), the extra continuation calls the scenario needs.
 */
import { readFileSync, existsSync } from "node:fs";

const [dir, ...versions] = process.argv.slice(2);
const F = 10_253;
// price-guard: every listing is due once per 20 h, so the measured hour (all due) is a full
// scan, repeated about 1.2 times a day; its other hourly ticks find nothing due.
const perDay = (route, n) => n * (route === "inventory-diff-check" ? 4 : route === "price-guard" ? 1.2 : 24);
const scenarios = ["50-1", "100-1", "200-1", "500-1"];

const rows = [];
for (const sc of scenarios) {
  for (const v of versions) {
    const file = `${dir}/${v}-${sc}.json`;
    if (!existsSync(file)) {
      rows.push({ sc, v, missing: true });
      continue;
    }
    const d = JSON.parse(readFileSync(file, "utf8"));
    let extra = 0;
    let fetchesDay = 0;
    for (const [route, r] of Object.entries(d.byRoute)) {
      extra += perDay(route, r.invocations - r.calls);
      fetchesDay += perDay(route, r.fetches);
    }
    const c = d.correctness;
    rows.push({
      sc,
      v,
      requestsDay: F + extra,
      fetchesHour: d.fetches,
      fetchesDay,
      maxPerInv: d.maxFetchesPerInvocation,
      overLimit: d.fetchesOverLimit,
      quotaErrors: d.baseQuotaErrors,
      baseShopHour: d.baseMaxCallsPerShopHour,
      txHour: d.db.transactions,
      growthKbHour: Math.round(d.db.bytesGrowth / 1024),
      invEvents: d.db.inventoryEvents,
      p95: d.wall.invocationP95Ms,
      max: d.wall.invocationMaxMs,
      unfinished: Object.values(d.byRoute).reduce((s, r) => s + r.unfinished, 0),
      changes: `${c.changesImported}/${c.baseChanges}`,
      orders: `${c.ordersRecorded}/${c.baseOrders + c.ebayOrders}`,
      stock: `${c.soldStockRight}/${c.soldItems}`,
      ebayStock: `${c.soldEbayStockRight}/${c.soldItems}`,
      errors: Object.values(d.syncErrors).reduce((s, n) => s + n, 0),
    });
  }
}

const head = [
  "無料+Std",
  "版",
  "Workerリクエスト/日(推定)",
  "外部API/時",
  "1回の最大fetch",
  "50超過で失敗したfetch",
  "BASE制限エラー",
  "BASE最大/店/時",
  "DBトランザクション/時",
  "DB増加KB/時",
  "在庫履歴行/時",
  "p95 ms",
  "最大 ms",
  "商品変更の反映",
  "注文の記録",
  "在庫(本体)",
  "在庫(eBay)",
  "同期エラー行",
];
console.log(`| ${head.join(" | ")} |`);
console.log(`|${head.map(() => "---").join("|")}|`);
for (const r of rows) {
  const [free, std] = r.sc.split("-");
  if (r.missing) {
    console.log(`| ${free}+${std} | ${r.v} | (結果なし) |`);
    continue;
  }
  console.log(
    `| ${free}+${std} | ${r.v} | ${r.requestsDay.toLocaleString()} | ${r.fetchesHour.toLocaleString()} | ${r.maxPerInv} | ${r.overLimit.toLocaleString()} | ${r.quotaErrors} | ${r.baseShopHour} | ${r.txHour.toLocaleString()} | ${r.growthKbHour.toLocaleString()} | ${r.invEvents} | ${r.p95} | ${r.max.toLocaleString()} | ${r.changes} | ${r.orders} | ${r.stock} | ${r.ebayStock} | ${r.errors.toLocaleString()} |`,
  );
}
