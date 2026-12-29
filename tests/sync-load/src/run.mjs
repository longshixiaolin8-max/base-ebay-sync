/**
 * Sync-engine load test (V14.2). One process = one phase of one scenario:
 *
 *   node run.mjs seed    --free 50 --standard 1          (current code: tenants, tokens, import)
 *   node run.mjs measure --free 50 --standard 1 --root <checkout> --minutes 60 --out x.json
 *
 * DATABASE_URL selects the database (run.sh copies one seeded template per code version).
 * `--root` is the checkout whose built handlers are measured, so the same seeded state is
 * run by the code before #87, after #87, and with V14.2.
 *
 * What is real: every handler, every database statement (Postgres), the request scope of
 * each invocation, the cron cadence and continuation loop of apps/admin/worker.ts.
 * What is fake: BASE and eBay (fake-world.mjs), with Workers Free's 50-fetch limit per
 * invocation and BASE's per-shop hourly/daily quota enforced; and the clock (simulated).
 */
import { existsSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { FakeWorld, invocation, makeShop } from "./fake-world.mjs";

const args = Object.fromEntries(
  process.argv.slice(3).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const phase = process.argv[2];
const FREE = Number(args.free ?? 50);
const STANDARD = Number(args.standard ?? 1);
const MINUTES = Number(args.minutes ?? 60);
const ROOT = args.root ?? new URL("../../..", import.meta.url).pathname;
const MAX_CONTINUATIONS = 40; // apps/admin/worker.ts

// ---- simulated clock -----------------------------------------------------------------
const SIM_START = Date.UTC(2027, 0, 4, 0, 0, 0); // a Monday, 00:00 UTC: every cron is due
const CATALOG_MODIFIED_SEC = Math.floor((SIM_START - 2 * 86_400_000) / 1000);
let simNow = phase === "seed" ? SIM_START - 3_600_000 : SIM_START;
const RealDate = Date;
class SimDate extends RealDate {
  constructor(...a) {
    if (a.length === 0) super(simNow);
    else super(...a);
  }
  static now() {
    return simNow;
  }
}
globalThis.Date = SimDate;

// Retry back-off sleeps (fetchWithRetry: 250 ms .. 5 s) pass instantly in simulated time but
// are counted, so a run full of failing calls does not take hours. Request timeouts (10 s)
// and the database driver's timers are left alone.
const realSetTimeout = globalThis.setTimeout;
let sleptMs = 0;
globalThis.setTimeout = (fn, ms, ...rest) => {
  if (typeof ms === "number" && ms >= 100 && ms < 10_000) {
    // Only fetchWithRetry's back-off counts as time a Worker would wait; other short
    // timers (e.g. the driver's graceful-close timeout) pass instantly uncounted.
    if (/fetchWithRetry|http\.js/.test(new Error().stack ?? "")) sleptMs += ms;
    return realSetTimeout(fn, 0, ...rest);
  }
  return realSetTimeout(fn, ms, ...rest);
};

// ---- environment and fake APIs (before any app module is loaded) ---------------------
process.env.ENCRYPTION_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.BASE_APP_CREDENTIALS = JSON.stringify({ clientId: "load", clientSecret: "load" });
process.env.EBAY_APP_CREDENTIALS = JSON.stringify({ clientId: "load", clientSecret: "load", ruName: "load", merchantLocationKey: "load" });
const world = new FakeWorld(() => simNow);
globalThis.fetch = (input, init) => world.fetch(input, init);

const tenantsSpec = [
  ...Array.from({ length: STANDARD }, (_, i) => ({ key: `s${i}`, plan: "standard", products: 1500 })),
  ...Array.from({ length: FREE }, (_, i) => ({ key: `f${i}`, plan: "free", products: 20 })),
];
tenantsSpec.forEach((t, i) => {
  t.shopId = `shop${i + 1}`;
  world.shops.set(t.shopId, makeShop(t.shopId, t.products, CATALOG_MODIFIED_SEC));
});

const mod = (p) => import(`${ROOT}/${p}`);
const shared = await mod("services/lambdas/shared/dist/index.js");
const dbmod = await mod("packages/db/dist/index.js");
const { sql } = await import(`${ROOT}/packages/db/node_modules/drizzle-orm/index.js`);
const handlers = {
  "sales-poller": (await mod("services/lambdas/sales-poller/dist/handler.js")).handler,
  "inventory-sync": (await mod("services/lambdas/inventory-sync-worker/dist/handler.js")).handler,
  "product-fetch": (await mod("services/lambdas/product-fetch/dist/handler.js")).handler,
  "inventory-diff-check": (await mod("services/lambdas/inventory-diff-check/dist/handler.js")).handler,
};
// V15 automatic repricing: measured only on checkouts that have it.
const hasPriceGuard = existsSync(`${ROOT}/services/lambdas/price-guard/dist/handler.js`);
if (hasPriceGuard) handlers["price-guard"] = (await mod("services/lambdas/price-guard/dist/handler.js")).handler;

const db = dbmod.createDbClient({ connectionString: process.env.DATABASE_URL });
const rows = async (q) => [...(await db.execute(q))];

// ---- one scheduled route call, like worker.ts callRoute -------------------------------
const stats = { requests: 0, scheduled: 0, byRoute: {}, routeErrors: {}, wallMs: [], maxFetchesPerInvocation: 0 };
async function callRoute(name) {
  let after;
  const r = (stats.byRoute[name] ??= { calls: 0, invocations: 0, fetches: 0, wallMs: 0, maxWallMs: 0, unfinished: 0 });
  r.calls += 1;
  for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
    stats.requests += 1;
    r.invocations += 1;
    const scope = { fetches: 0 };
    const t0 = performance.now();
    const cpu0 = process.cpuUsage();
    const slept0 = sleptMs;
    let result;
    try {
      result = await invocation.run(scope, () => shared.runInRequestScope(() => handlers[name](after === undefined ? {} : { after })));
    } catch (err) {
      stats.routeErrors[name] = (stats.routeErrors[name] ?? 0) + 1;
      if (stats.routeErrors[name] <= 3) console.error(`[${name}] ${err.message}`);
    }
    // Wall time as Workers would see it: real time plus the back-off it slept.
    const ms = performance.now() - t0 + (sleptMs - slept0);
    // CPU of this process during the invocation (the handler, the DB driver and the fake APIs;
    // not Postgres). An upper bound for the Worker's CPU time, which excludes I/O waits.
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1000;
    r.maxCpuMs = Math.max(r.maxCpuMs ?? 0, Math.round(cpuMs * 10) / 10);
    (r.cpuMs ??= []).push(cpuMs);
    stats.wallMs.push(ms);
    r.wallMs += ms;
    r.maxWallMs = Math.max(r.maxWallMs, ms);
    r.fetches += scope.fetches;
    stats.maxFetchesPerInvocation = Math.max(stats.maxFetchesPerInvocation, scope.fetches);
    if (result && typeof result === "object" && result.stats && typeof result.stats.checked === "number") {
      const acc = (r.handlerStats ??= { checked: 0, held: 0, lossRisk: 0, paused: 0, capReached: 0, changed: 0 });
      for (const k of ["checked", "held", "lossRisk", "paused", "capReached"]) acc[k] += result.stats[k] ?? 0;
      acc.changed += Object.values(result.stats.changed ?? {}).reduce((a, b) => a + b, 0);
    }
    after = result && typeof result === "object" ? result.next : undefined;
    if (!after) return;
  }
  r.unfinished += 1;
}

// ---- seed ---------------------------------------------------------------------------
async function seed() {
  const ids = [];
  for (const t of tenantsSpec) {
    const { id } = await dbmod.createTrialTenant(db, `load ${t.key}`, { plan: t.plan, contactEmail: `${t.key}@load.test`, trialEndsAt: new RealDate(SIM_START + 365 * 86_400_000) });
    t.id = id;
    ids.push(id);
    await db.execute(sql`UPDATE tenants SET status = 'active', plan = ${t.plan} WHERE id = ${id}`);
    const i = tenantsSpec.indexOf(t);
    // Tokens expire across the measured hour, as real 1-hour BASE tokens do.
    await shared.saveOAuthToken(db, id, "base", t.shopId, {
      accessToken: `base:${t.shopId}:0`,
      refreshToken: `refresh:${t.shopId}`,
      expiresAt: new RealDate(SIM_START + ((i * 7) % 60) * 60_000 + 6 * 60_000),
      scope: null,
    });
    await shared.saveOAuthToken(db, id, "ebay", `ebay-${t.shopId}`, {
      accessToken: `ebay:${t.shopId}:0`,
      refreshToken: `ebay-refresh:${t.shopId}`,
      expiresAt: new RealDate(SIM_START + 2 * 3_600_000),
      scope: null,
    });
  }
  // Import every catalog (current code), then publish every product on eBay too.
  for (let round = 0; round < 20; round++) {
    await callRoute("product-fetch");
    const [{ n }] = await rows(sql`SELECT count(*)::int AS n FROM product_master`);
    if (n >= tenantsSpec.reduce((s, t) => s + t.products, 0)) break;
    simNow += 60_000;
  }
  await db.execute(sql`
    INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status, last_synced_at)
    SELECT tenant_id, id, 'ebay', sku, 'published', now() FROM product_master
    ON CONFLICT DO NOTHING`);
  await db.execute(sql`UPDATE inventory_master SET safety_stock_buffer = 0`);
  await db.execute(sql`UPDATE sync_jobs SET status = 'completed' WHERE status IN ('pending', 'failed')`);
  await db.execute(sql`DELETE FROM jobs`);
  await db.execute(sql`DELETE FROM sync_errors`);
  const [{ n }] = await rows(sql`SELECT count(*)::int AS n FROM product_master`);
  console.log(JSON.stringify({ seeded: { tenants: ids.length, products: n, fetches: world.metrics.fetches } }));
}

// ---- measure -------------------------------------------------------------------------
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function measure() {
  const tenantIds = await rows(sql`SELECT id, contact_email FROM tenants WHERE contact_email LIKE '%@load.test'`);
  const byKey = new Map(tenantIds.map((r) => [r.contact_email.split("@")[0], r.id]));
  for (const t of tenantsSpec) t.id = byKey.get(t.key);
  if (hasPriceGuard) {
    // Worst case for V15: every tenant turned automatic repricing on and every product has a
    // known cost and shipping, so every listing is evaluated (none is held for missing input).
    const core = await mod("packages/core/dist/index.js");
    const policy = core.ProfitPolicy.parse({
      ebayFees: [{ label: "load fee", rateBps: 1325, fixedUsdCents: 40 }],
      payoutFxSpreadBps: 200,
      costBasis: "product_cost",
      baseFeeRateBps: 0,
      baseFeeFixedJpy: 0,
      minimumProfitJpy: 500,
      targetMarkupBps: 3000,
      repricing: { ...core.DEFAULT_REPRICING_POLICY, enabled: true, onLoss: "pause" },
      confirmedAt: new RealDate(SIM_START).toISOString(),
    });
    for (const t of tenantsSpec) await dbmod.setProfitPolicy(db, t.id, policy);
    await db.execute(sql`UPDATE tenants SET default_shipping_cost_jpy_intl = 2000, default_shipping_cost_jpy_domestic = 600 WHERE contact_email LIKE '%@load.test'`);
    await db.execute(sql`UPDATE product_master SET cost_jpy = price_jpy / 2`);
  }
  const statBefore = (await rows(sql`SELECT xact_commit::bigint AS c, tup_inserted::bigint AS i, tup_updated::bigint AS u, tup_deleted::bigint AS d FROM pg_stat_database WHERE datname = current_database()`))[0];
  const sizeBefore = Number((await rows(sql`SELECT pg_database_size(current_database())::bigint AS b`))[0].b);
  const tableSizes = async () =>
    new Map((await rows(sql`SELECT relname, pg_total_relation_size(relid)::bigint AS b FROM pg_stat_user_tables`)).map((r) => [r.relname, Number(r.b)]));
  const tablesBefore = await tableSizes();
  const evBefore = Number((await rows(sql`SELECT count(*)::bigint AS n FROM inventory_events`))[0].n);

  const rand = prng(42);
  const generated = { changes: 0, baseOrders: 0, ebayOrders: 0, changedItems: new Map(), soldItems: new Map(), ebaySoldItems: new Map() };
  const wall0 = performance.now();
  for (let m = 0; m < MINUTES; m++) {
    simNow = SIM_START + m * 60_000;
    const nowSec = Math.floor(simNow / 1000);
    // What happens on the marketplaces this minute. The last 15 minutes only let the
    // engine catch up, so every change had one full product-fetch cycle to be imported.
    for (const t of m < MINUTES - 15 ? tenantsSpec : []) {
      const shop = world.shops.get(t.shopId);
      const items = [...shop.items.values()];
      const changeRate = t.plan === "free" ? 1 / 1440 : 15 / 60; // per minute
      const orderRate = t.plan === "free" ? 1 / 1440 : 6 / 60;
      if (rand() < changeRate) {
        const item = items[Math.floor(rand() * items.length)];
        item.price += 100;
        item.modified = nowSec;
        generated.changes += 1;
        generated.changedItems.set(`${t.id}|base-${item.item_id}`, item);
      }
      if (rand() < orderRate) {
        const item = items[Math.floor(rand() * items.length)];
        if (item.stock > 0) {
          item.stock -= 1;
          item.modified = nowSec;
          shop.orders.push({ unique_key: `o-${t.shopId}-${m}`, ordered: nowSec, item_id: item.item_id });
          const ebaySold = generated.ebaySoldItems.get(`${t.id}|base-${item.item_id}`);
          if (ebaySold) ebaySold.baseSoldAfter = (ebaySold.baseSoldAfter ?? 0) + 1;
          generated.baseOrders += 1;
          generated.soldItems.set(`${t.id}|base-${item.item_id}`, item);
        }
      }
      if (t.plan !== "free" && (m === 20 || m === 50)) {
        const item = items[(m * 37) % items.length];
        if (!world.ebayOrders.has(t.shopId)) world.ebayOrders.set(t.shopId, []);
        world.ebayOrders.get(t.shopId).push({
          orderId: `eo-${t.shopId}-${m}`,
          creationDate: new RealDate(simNow).toISOString(),
          lineItems: [{ lineItemId: `li-${m}`, sku: `base-${item.item_id}`, quantity: 1, total: { value: "20.00", currency: "USD" } }],
        });
        world.ebay.set(`base-${item.item_id}`, (world.ebay.get(`base-${item.item_id}`) ?? 10) - 1);
        generated.ebayOrders += 1;
        // The stock everyone should end on: what BASE had, less every sale made since on
        // either site (BASE's own decrements land on item.stock; each eBay one is counted).
        const key = `${t.id}|base-${item.item_id}`;
        const sold = generated.ebaySoldItems.get(key) ?? { item, ebaySold: 0, baseStockBefore: item.stock };
        sold.ebaySold += 1;
        generated.ebaySoldItems.set(key, sold);
      }
    }
    // The worker's per-minute tick (apps/admin/lib/cron-schedule.ts).
    stats.scheduled += 1;
    stats.requests += 1;
    await callRoute("sales-poller");
    await callRoute("inventory-sync");
    if (m % 15 === 0) await callRoute("product-fetch");
    if (m === 0) await callRoute("inventory-diff-check");
    if (m === 23 && hasPriceGuard) await callRoute("price-guard");
  }
  const wallTotal = performance.now() - wall0;

  const statAfter = (await rows(sql`SELECT xact_commit::bigint AS c, tup_inserted::bigint AS i, tup_updated::bigint AS u, tup_deleted::bigint AS d FROM pg_stat_database WHERE datname = current_database()`))[0];
  const sizeAfter = Number((await rows(sql`SELECT pg_database_size(current_database())::bigint AS b`))[0].b);
  const tablesAfter = await tableSizes();
  const tableGrowth = Object.fromEntries(
    [...tablesAfter].map(([t, b]) => [t, b - (tablesBefore.get(t) ?? 0)]).filter(([, g]) => g > 0).sort((a, b) => b[1] - a[1]).slice(0, 8),
  );
  const evAfter = Number((await rows(sql`SELECT count(*)::bigint AS n FROM inventory_events`))[0].n);
  const errors = await rows(sql`SELECT error_code, count(*)::int AS n FROM sync_errors GROUP BY error_code ORDER BY n DESC`);
  const orders = Number((await rows(sql`SELECT count(*)::int AS n FROM orders`))[0].n);

  // Freshness: of the products changed on BASE, how many does the platform hold as current?
  let fresh = 0;
  const notImported = [];
  for (const [key, item] of generated.changedItems) {
    const [tenantId, sku] = key.split("|");
    const [row] = await rows(sql`SELECT price_jpy FROM product_master WHERE tenant_id = ${tenantId} AND sku = ${sku}`);
    if (row && Number(row.price_jpy) === item.price) fresh += 1;
    else notImported.push({ sku, minute: (item.modified * 1000 - SIM_START) / 60_000, base: item.price, platform: row ? Number(row.price_jpy) : null });
  }
  // Stock: of the products sold on BASE, is the platform's and eBay's stock right?
  let stockOk = 0;
  const stockMismatches = [];
  let ebayOk = 0;
  for (const [key, item] of generated.soldItems) {
    const [tenantId, sku] = key.split("|");
    const [row] = await rows(sql`SELECT im.quantity FROM inventory_master im JOIN product_master p ON p.id = im.product_id WHERE p.tenant_id = ${tenantId} AND p.sku = ${sku}`);
    if (row && Number(row.quantity) === item.stock) stockOk += 1;
    if ((world.ebay.get(sku) ?? 10) === item.stock) ebayOk += 1;
    if (!row || Number(row.quantity) !== item.stock || (world.ebay.get(sku) ?? 10) !== item.stock) {
      const events = await rows(sql`SELECT e.event_type, e.channel, e.quantity_delta, e.absolute_quantity, e.applied, e.skipped_reason, e.external_event_id, e.sequence_at FROM inventory_events e JOIN product_master p ON p.id = e.product_id WHERE p.tenant_id = ${tenantId} AND p.sku = ${sku} ORDER BY e.created_at`);
      const jobs = await rows(sql`SELECT type, status, attempts, last_error, available_at, payload FROM jobs WHERE payload::text LIKE ${"%" + sku + "%"} ORDER BY created_at`);
      stockMismatches.push({ tenantId, sku, expected: item.stock, platform: row ? Number(row.quantity) : null, ebay: world.ebay.get(sku) ?? 10, events, jobs: jobs.slice(-10) });
    }
  }

  // Stock of the products sold on eBay: the unit must come off BASE, the platform and eBay
  // exactly once (before V2 決定 70 it came off the platform twice once BASE reported back).
  let ebaySoldOk = 0;
  for (const [key, sold] of generated.ebaySoldItems) {
    const [tenantId, sku] = key.split("|");
    const expected = sold.baseStockBefore - sold.ebaySold - (sold.baseSoldAfter ?? 0);
    const [row] = await rows(sql`SELECT im.quantity, im.ebay_sold_since_base_sync AS pending FROM inventory_master im JOIN product_master p ON p.id = im.product_id WHERE p.tenant_id = ${tenantId} AND p.sku = ${sku}`);
    const platform = row ? Number(row.quantity) : null;
    const ebay = world.ebay.get(sku) ?? 10;
    if (platform === expected && sold.item.stock === expected && ebay === expected) ebaySoldOk += 1;
    else stockMismatches.push({ kind: "ebay_sale", tenantId, sku, expected, platform, base: sold.item.stock, ebay, pending: row ? Number(row.pending) : null });
  }

  const sorted = [...stats.wallMs].sort((a, b) => a - b);
  const pct = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0);
  const result = {
    root: ROOT,
    scenario: { free: FREE, standard: STANDARD, minutes: MINUTES },
    workerRequests: stats.requests,
    scheduledEvents: stats.scheduled,
    byRoute: Object.fromEntries(
      Object.entries(stats.byRoute).map(([k, { cpuMs = [], ...v }]) => {
        const c = [...cpuMs].sort((a, b) => a - b);
        const cpuP95Ms = Math.round((c[Math.min(c.length - 1, Math.floor(0.95 * c.length))] ?? 0) * 10) / 10;
        return [k, { ...v, wallMs: Math.round(v.wallMs), maxWallMs: Math.round(v.maxWallMs), cpuP95Ms }];
      }),
    ),
    routeErrors: stats.routeErrors,
    fetches: world.metrics.fetches,
    fetchesByKind: world.metrics.byKind,
    fetchesOverLimit: world.metrics.overLimit,
    maxFetchesPerInvocation: stats.maxFetchesPerInvocation,
    baseQuotaErrors: world.metrics.baseQuotaErrors,
    baseMaxCallsPerShopHour: world.metrics.perShopHourMax,
    db: {
      transactions: Number(statAfter.c) - Number(statBefore.c),
      rowsInserted: Number(statAfter.i) - Number(statBefore.i),
      rowsUpdated: Number(statAfter.u) - Number(statBefore.u),
      rowsDeleted: Number(statAfter.d) - Number(statBefore.d),
      bytesGrowth: sizeAfter - sizeBefore,
      inventoryEvents: evAfter - evBefore,
      tableGrowth,
    },
    syncErrors: Object.fromEntries(errors.map((e) => [e.error_code, e.n])),
    wall: { totalMs: Math.round(wallTotal), retrySleepMs: Math.round(sleptMs), invocationP50Ms: pct(0.5), invocationP95Ms: pct(0.95), invocationMaxMs: Math.round(sorted.at(-1) ?? 0) },
    correctness: {
      baseChanges: generated.changes,
      // Items, not changes: one changed twice in the hour counts once here.
      changedItems: generated.changedItems.size,
      changesImported: fresh,
      baseOrders: generated.baseOrders,
      ebayOrders: generated.ebayOrders,
      ordersRecorded: orders,
      soldStockRight: stockOk,
      soldEbayStockRight: ebayOk,
      soldItems: generated.soldItems.size,
      ebaySoldItems: generated.ebaySoldItems.size,
      ebaySoldStockRight: ebaySoldOk,
    },
    stockMismatches,
    notImported,
  };
  const out = JSON.stringify(result, null, 2);
  if (args.out) (await import("node:fs")).writeFileSync(args.out, out);
  console.log(out);
}

try {
  if (phase === "seed") await seed();
  else await measure();
} finally {
  await db.$client.end({ timeout: 5 });
}
process.exit(0);
