/**
 * BASE -> rules / AI -> auto-publish -> eBay, end to end, on a real Postgres.
 *
 * V14.4: the rules run first. The synthetic catalog's titles are outside the built-in
 * glossary, so they still need the AI -- except products whose condition is not stated: the
 * AI cannot know it either, so they go to the merchant's review queue without an AI call.
 * A separate case lists a product the rules fully cover, with no AI call at all.
 *
 * Every database statement is the production code path: product-fetch's upsertProduct and
 * outbox dispatcher, the jobs-table queue, ai-generate-worker's admission/settle and
 * auto-publish gate, ebay-sync-worker's publish gates (isolation, confidence, content
 * consistency, anomaly, required aspects, final safety check, monthly quota). Only the
 * three external services are replaced: the AI model (a deterministic fake that obeys the
 * prompt's honesty rules), the eBay API (records calls), and credential lookup.
 *
 * PIPELINE_N (default 60) sets the catalog size; PIPELINE_CONCURRENCY (default 4) how many
 * worker invocations run side by side, like overlapping cron ticks. `pnpm bench` runs a
 * bigger N and prints per-stage throughput. Skipped without DATABASE_URL.
 */
import { aiSettledMilliJpy, computePriceBands, GEMINI_FREE_POOL, DEFAULT_REPRICING_POLICY, type ExternalProduct, getPlanLimits, ProfitPolicy } from "@ai-ec/core";
import { EbayApiError } from "@ai-ec/adapter-ebay";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const DATABASE_URL = process.env.DATABASE_URL;
const N = Number(process.env.PIPELINE_N ?? 60);
const CONCURRENCY = Number(process.env.PIPELINE_CONCURRENCY ?? 4);
/** The first model of the free pool: a fresh day's quota serves every call from it. */
const MODEL = "gemini-3.1-flash-lite";

// ---- fake AI: honest about what the source says ------------------------------------
let aiCalls = 0;
function fakeListing(rawPrompt: unknown) {
  aiCalls++;
  // Read only the source facts, never the instructions around them.
  const user = (rawPrompt as { user: string }).user;
  // V16 phrase translation: literal words only, like the real model is asked to.
  if (/translate Japanese product-name words/.test((rawPrompt as { system: string }).system)) {
    const { phrases } = JSON.parse(user) as { phrases: string[] };
    const words: Record<string, string> = { 象牙: "Ivory", 手作り: "Handmade", 陶器: "Pottery", カップ: "Cup" };
    return { translations: Object.fromEntries(phrases.map((p) => [p, words[p] ?? "Item"])) };
  }
  const title = /- Title: (.*)/.exec(user)?.[1] ?? "";
  const description = /- Description: (.*)/.exec(user)?.[1] ?? "";
  const conditionStated = /新品|中古/.test(description);
  const restricted = title.includes("象牙");
  return {
    titleEn: restricted ? "Ivory carving ornament" : "Handmade ceramic cup",
    descriptionHtmlEn: "<p>Handmade ceramic cup from Japan.</p>",
    categoryCandidates: [{ ebayCategoryId: "262997", label: "Pottery & Glass > Cups" }],
    itemSpecifics: { Brand: null, Material: null, Size: null },
    seoKeywords: ["ceramic", "japan"],
    suggestedPriceUsd: 24.5,
    condition: conditionStated ? "NEW" : "USED_EXCELLENT",
    confidenceFlags: {
      brand: "unknown",
      material: "unknown",
      size: "unknown",
      condition: conditionStated ? "confirmed" : "unknown",
      authenticity: "uncertain",
    },
    needsHumanReview: true,
    reviewNotes: [],
  };
}
/** Models that answered, in call order: the real pool router picks them and counts them in Postgres. */
const servedBy: string[] = [];
/** Google's OpenAI-compatible endpoint, answered by the fake model above. */
async function fakeGeminiFetch(_url: unknown, init?: { body?: unknown }): Promise<Response> {
  const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ content: string }> };
  servedBy.push(body.model);
  const data = fakeListing({ system: body.messages[0]!.content, user: body.messages[1]!.content });
  return new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }], usage: { prompt_tokens: 2500, completion_tokens: 1200 } }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}
vi.mock("@ai-ec/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ai-ec/ai")>();
  return {
    ...actual,
    // Only the network is replaced: model order, quota counting and billing are the real router.
    createPoolClient: (opts: Parameters<typeof actual.createPoolClient>[0]) =>
      actual.createPoolClient({ ...opts, fetchImpl: fakeGeminiFetch as unknown as typeof fetch }),
  };
});

// ---- fake eBay ----------------------------------------------------------------------
const created: string[] = [];
const updated: string[] = [];
const updatedPrices = new Map<string, number>();
/** Titles eBay refuses, and the stock it was sent on its own. */
let refusedTitle: string | null = null;
const stockAlone: Array<[string, number]> = [];
const fakeEbay = {
  getApplicationAccessToken: async () => "app-token",
  getRequiredItemAspects: async () => ["Brand"],
  getConditionPolicies: async () => ["1000", "1500", "3000"].map((conditionId) => ({ conditionId, conditionDescription: "", needsDetails: false })),
  getItemAspectSpecs: async () => [{ name: "Brand", required: true, selectionOnly: false, multi: false, values: [] }],
  suggestCategories: async (_token: string, query: string) =>
    query === "plate" ? [{ ebayCategoryId: "262998", label: "Plates", path: "Pottery & Glass > Pottery & China > Plates" }] : [],
  createListing: async (_token: string, input: { sku: string; ebay?: { merchantLocationKey?: string; returnPolicyId?: string } }) => {
    // As eBay does: no ship-from place or policies, no listing.
    if (input.ebay?.merchantLocationKey !== "shop-1" || input.ebay.returnPolicyId !== "r1") throw new Error("No <Item.Country> exists");
    created.push(input.sku);
    return { externalId: input.sku };
  },
  setInventory: async (_token: string, externalId: string, quantity: number) => {
    stockAlone.push([externalId, quantity]);
  },
  updateListing: async (_token: string, externalId: string, input: { priceUsd?: number }) => {
    if (refusedTitle === externalId) throw new EbayApiError(400, JSON.stringify({ errors: [{ errorId: 25002, message: "The title is not allowed." }] }));
    updated.push(externalId);
    if (input.priceUsd !== undefined) updatedPrices.set(externalId, input.priceUsd);
  },
  createShippingFulfillment: async () => ({ fulfillmentId: "f-1" }),
};
/** BASE items with variations: what the fake BASE answers when asked before a first listing. */
const withVariations = new Set<string>();
vi.mock("@ai-ec/lambda-shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ai-ec/lambda-shared")>();
  return {
    ...actual,
    getAppCredentials: async () => ({}),
    createEbayAdapter: () => fakeEbay,
    // The eBay category step lives in lambda-shared and builds its own adapter there.
    createTaxonomyClient: async () => ({
      suggest: (query: string) => fakeEbay.suggestCategories("app-token", query),
      aspectSpecs: () => fakeEbay.getItemAspectSpecs(),
    }),
    listConnectedAccountIds: async () => ["ebay-account-1"],
    getValidAccessToken: async () => "user-token",
    checkBaseItemForEbay: async (_db: unknown, _tenantId: string, sku: string) => (withVariations.has(sku) ? "variations" : "ok"),
  };
});

const { enqueue, getDb, getQueueUrls } = await import("@ai-ec/lambda-shared");
const { applySaleWithOutbox, setAutoPublishPolicy, setProfitPolicy, writeFxQuote } = await import("@ai-ec/db");

// V15: auto-publish needs a proven-profitable price. Example settings only (not eBay's real fees).
const PROFIT_POLICY = ProfitPolicy.parse({
  ebayFees: [{ label: "fee", rateBps: 1325, fixedUsdCents: 40 }],
  payoutFxSpreadBps: 200,
  costBasis: "base_price",
  baseFeeRateBps: 0,
  baseFeeFixedJpy: 0,
  minimumProfitJpy: 0,
  targetMarkupBps: 1000,
  repricing: DEFAULT_REPRICING_POLICY,
  confirmedAt: "2026-12-01T00:00:00.000Z",
});
const INTL_SHIPPING_JPY = 1500;
const fxNow = () => ({ usdPerJpy: 1 / 150, rateDate: new Date().toISOString().slice(0, 10), fetchedAt: new Date() });
const { upsertProduct, upsertProducts, dispatchPendingOutboxJobs } = await import("@ai-ec/lambda-product-fetch");
const aiWorker = await import("@ai-ec/lambda-ai-generate-worker");
const ebayWorker = await import("@ai-ec/lambda-ebay-sync-worker");

type Db = ReturnType<typeof getDb>;

/** BASE's items/search page size (adapter-base). */
const PAGE = 100;

/** Kind of each synthetic product: what the auto-publish gate must decide for it. */
function kindOf(i: number): "publish" | "restricted" | "no_condition" {
  if (i % 10 === 3) return "restricted";
  if (i % 10 === 7) return "no_condition";
  return "publish";
}

function baseItem(i: number, title?: string): ExternalProduct {
  const kind = kindOf(i);
  return {
    externalId: `e2e-${i}`,
    title: title ?? (kind === "restricted" ? `象牙の置物 ${i}` : `手作りの陶器カップ ${i}`),
    descriptionHtml: kind === "no_condition" ? "<p>手作りのカップです。</p>" : "<p>新品・未使用の手作りカップです。</p>",
    priceJpy: 3000 + (i % 50) * 100,
    quantity: 5,
    images: [`https://img.example/${i}.jpg`],
    updatedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i % 60)),
  };
}

/** Run worker invocations side by side until none of them finds a claimable job. */
async function drain(run: () => Promise<{ processed: number; failed: number }>) {
  let processed = 0;
  let failed = 0;
  for (;;) {
    const results = await Promise.all(Array.from({ length: CONCURRENCY }, run));
    const p = results.reduce((s, r) => s + r.processed, 0);
    const f = results.reduce((s, r) => s + r.failed, 0);
    processed += p;
    failed += f;
    if (p + f === 0) return { processed, failed };
  }
}

/** The first few recorded errors, so a failing run says why instead of just a count. */
async function recentErrors(db: Db, tenantId: string): Promise<string[]> {
  const rows = await db.execute<{ e: string }>(sql`
    SELECT error_code || ': ' || left(error_message, 300) AS e FROM sync_errors
    WHERE tenant_id = ${tenantId} ORDER BY created_at DESC LIMIT 3`);
  return rows.map((r) => r.e);
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; result: T }> {
  const t0 = performance.now();
  const result = await fn();
  return { ms: performance.now() - t0, result };
}

async function count(db: Db, query: ReturnType<typeof sql>): Promise<number> {
  const [row] = await db.execute<{ n: string }>(query);
  return Number(row!.n);
}

/** Delete every row of the test tenant, children first, without hard-coding the FK order. */
async function deleteTenant(db: Db, tenantId: string) {
  await db.execute(sql`DELETE FROM jobs WHERE payload->>'tenantId' = ${tenantId}`);
  const tables = await db.execute<{ table_name: string }>(sql`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'tenant_id' AND table_name <> 'tenants'`);
  let remaining = tables.map((t) => t.table_name);
  for (let pass = 0; pass < 10 && remaining.length > 0; pass++) {
    const failed: string[] = [];
    for (const table of remaining) {
      try {
        await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
      } catch {
        failed.push(table);
      }
    }
    remaining = failed;
  }
  await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
}

describe.skipIf(!DATABASE_URL)(`BASE -> rules/AI -> eBay pipeline, ${N} products (real Postgres, fake AI and eBay)`, () => {
  let db: Db;
  let tenantId: string;
  const timings: Record<string, number> = {};
  let publishedCount = 0;

  beforeAll(async () => {
    process.env.AI_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "test-free-key";
    db = getDb();
    // The free pool's counters are shared by every tenant; start this run from an empty day.
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE 'aiq:%' AND window_start > now() - interval '3 days'`);
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO tenants (name, plan, status) VALUES ('pipeline-e2e', 'business', 'active') RETURNING id`,
    );
    tenantId = row!.id;
    await setAutoPublishPolicy(db, tenantId, {
      enabled: true,
      acknowledgedListingFees: true,
      minPriceJpy: null,
      maxPriceJpy: null,
      maxPerDay: 10_000,
      allowSellerStatedBrands: false,
    });
    await setProfitPolicy(db, tenantId, PROFIT_POLICY);
    await db.execute(sql`UPDATE tenants SET default_shipping_cost_jpy_intl = ${INTL_SHIPPING_JPY},
      ebay_location_key = 'shop-1', ebay_fulfillment_policy_id = 'f1', ebay_payment_policy_id = 'p1', ebay_return_policy_id = 'r1' WHERE id = ${tenantId}`);
    // The shared FX quote, as the worker's cache holds it (no external call from the test).
    await writeFxQuote(db, fxNow(), "test");
  }, 60_000);

  /** Items each stage actually handled, for the per-second figure. */
  const itemsFor = (stage: string) =>
    stage === "ai" ? Math.min(N, getPlanLimits("business").maxAiGenerationsPerDay) : stage === "ebay" ? publishedCount : N;

  afterAll(async () => {
    if (tenantId) await deleteTenant(db, tenantId);
    console.log(
      `[pipeline-e2e] N=${N} concurrency=${CONCURRENCY} ` +
        Object.entries(timings)
          .map(([k, ms]) => `${k}=${ms.toFixed(0)}ms (${((itemsFor(k) / ms) * 1000).toFixed(1)}/s)`)
          .join(" "),
    );
  }, 120_000);

  it("imports, generates, gates and publishes every eligible product exactly once, within the plan's AI limits", async () => {
    const queues = getQueueUrls();
    const limits = getPlanLimits("business");
    // No stated condition: held for the merchant before any AI call (V14.4), never AI-metered.
    const noCondition = Array.from({ length: N }, (_, i) => kindOf(i)).filter((k) => k === "no_condition").length;
    const aiNeeded = N - noCondition;
    const admitted = Math.min(aiNeeded, limits.maxAiGenerationsPerDay);

    const imported = await timed(async () => {
      // Pages of 100, like BASE's items/search (product-fetch upserts one page at a time).
      for (let start = 0; start < N; start += PAGE) {
        const page = Array.from({ length: Math.min(PAGE, N - start) }, (_, k) => baseItem(start + k));
        await upsertProducts(db, tenantId, page, true);
      }
    });
    timings.import = imported.ms;

    const dispatched = await timed(() => dispatchPendingOutboxJobs(db, queues, tenantId));
    timings.dispatch = dispatched.ms;

    const ai = await timed(() => drain(aiWorker.handler));
    timings.ai = ai.ms;
    expect({ ...ai.result, errors: ai.result.failed ? await recentErrors(db, tenantId) : [] }).toEqual({
      processed: admitted + noCondition,
      failed: 0,
      errors: [],
    });
    expect(aiCalls).toBe(admitted);
    const held = await db.execute<{ gaps: string[]; reason: string }>(sql`
      SELECT gaps, reason FROM listing_holds WHERE tenant_id = ${tenantId}`);
    expect(held).toHaveLength(noCondition);
    // The title is outside the glossary too, but the AI is not called for a product it could not finish.
    for (const h of held) expect(h).toEqual({ gaps: expect.arrayContaining(["condition_not_stated"]), reason: "needs_merchant" });

    // Over the plan's JST-day AI limit: deferred to the next day, never dropped or failed.
    const deferred = aiNeeded - admitted;
    expect(
      await count(db, sql`SELECT count(*) AS n FROM jobs WHERE payload->>'tenantId' = ${tenantId} AND type = 'ai_generate' AND status = 'pending' AND available_at > now()`),
    ).toBe(deferred);

    // Which products got a draft decides what the gate should have done with each.
    const drafted = await db.execute<{ sku: string }>(sql`
      SELECT pm.sku FROM ai_listing_draft d JOIN product_master pm ON pm.id = d.product_id WHERE d.tenant_id = ${tenantId}`);
    const draftedIdx = drafted.map((r) => Number(r.sku.replace("base-e2e-", "")));
    expect(new Set(draftedIdx).size).toBe(admitted);
    const ofKind = (k: ReturnType<typeof kindOf>) => draftedIdx.filter((i) => kindOf(i) === k).length;
    const expectedPublished = ofKind("publish");
    publishedCount = expectedPublished;

    const ebay = await timed(() => drain(ebayWorker.handler));
    timings.ebay = ebay.ms;
    expect({ ...ebay.result, errors: ebay.result.failed ? await recentErrors(db, tenantId) : [] }).toEqual({
      processed: expectedPublished,
      failed: 0,
      errors: [],
    });

    // Exactly the eligible products went to eBay, once each.
    expect(created).toHaveLength(expectedPublished);
    expect(new Set(created).size).toBe(expectedPublished);
    expect(
      await count(db, sql`SELECT count(*) AS n FROM channel_listings WHERE tenant_id = ${tenantId} AND channel = 'ebay' AND status = 'published'`),
    ).toBe(expectedPublished);
    expect(
      await count(db, sql`SELECT count(*) AS n FROM channel_listings WHERE tenant_id = ${tenantId} AND channel = 'ebay' AND status = 'pending_approval'`),
    ).toBe(admitted - expectedPublished);

    // Every held product says why.
    const holds = await db.execute<{ reasons: string[] }>(sql`
      SELECT "after"->'reasons' AS reasons FROM audit_log
      WHERE tenant_id = ${tenantId} AND action = 'ebay_auto_publish_held'`);
    expect(holds).toHaveLength(admitted - expectedPublished);
    const reasonCounts = holds.flatMap((h) => h.reasons).reduce<Record<string, number>>((acc, r) => ({ ...acc, [r]: (acc[r] ?? 0) + 1 }), {});
    expect(reasonCounts.restricted_keyword ?? 0).toBe(ofKind("restricted"));
    expect(ofKind("no_condition")).toBe(0);

    // Metering: one processing per draft, cost settled to the measured tokens (no reservation left over).
    const usage = await db.execute<{ metric: string; n: string }>(sql`
      SELECT metric, sum("count")::text AS n FROM usage_counters WHERE tenant_id = ${tenantId} GROUP BY metric`);
    const byMetric = Object.fromEntries(usage.map((u) => [u.metric, Number(u.n)]));
    expect(byMetric.ai_generation_daily).toBe(admitted);
    // The router serves from the pool's first model until its daily quota, then the next
    // (only past 500 calls, i.e. with a large PIPELINE_N), and counts every call in Postgres.
    expect(servedBy).toHaveLength(admitted);
    expect(servedBy.slice(0, GEMINI_FREE_POOL[0]!.rpd)).toEqual(Array(Math.min(admitted, GEMINI_FREE_POOL[0]!.rpd)).fill(MODEL));
    const tokens = { inputTokens: 2500, outputTokens: 1200 };
    expect(byMetric.ai_cost_mjpy).toBe(servedBy.reduce((sum, m) => sum + aiSettledMilliJpy(m, "paid", tokens), 0));
    const pool = await db.execute<{ n: string }>(sql`
      SELECT coalesce(sum(calls), 0)::text AS n FROM api_rate_counters
      WHERE scope LIKE 'aiq:%:d' AND window_start > now() - interval '2 days'`);
    expect(Number(pool[0]!.n)).toBe(admitted);
    expect(byMetric.auto_publish_daily).toBe(expectedPublished);
    expect(
      await count(db, sql`SELECT count(*) AS n FROM jobs WHERE payload->>'tenantId' = ${tenantId} AND status NOT IN ('completed', 'pending')`),
    ).toBe(0);
  }, 30 * 60_000);

  it("is a no-op when the same catalog is polled and the workers run again", async () => {
    const before = { ai: aiCalls, created: created.length };
    for (let i = 0; i < Math.min(N, 50); i++) await upsertProduct(db, tenantId, baseItem(i), true);
    await dispatchPendingOutboxJobs(db, getQueueUrls(), tenantId);
    expect(await drain(aiWorker.handler)).toEqual({ processed: 0, failed: 0 });
    expect(await drain(ebayWorker.handler)).toEqual({ processed: 0, failed: 0 });
    expect({ ai: aiCalls, created: created.length }).toEqual(before);
  }, 5 * 60_000);

  it("a product the rules fully cover is drafted and auto-published with no AI call (V14.4)", async () => {
    const before = { ai: aiCalls, created: created.length };
    const item = { ...baseItem(900_000, "有田焼 小皿"), descriptionHtml: "<p>未使用品です。</p>" };
    await upsertProduct(db, tenantId, item, true);
    await dispatchPendingOutboxJobs(db, getQueueUrls(), tenantId);
    // Other products may be waiting for tomorrow's AI quota; only this one is due now.
    expect(await drain(aiWorker.handler)).toEqual({ processed: 1, failed: 0 });
    expect(aiCalls).toBe(before.ai);

    const [draft] = await db.execute<{ generation_source: string; title_en: string; category: string }>(sql`
      SELECT d.generation_source, d.title_en, d.category_candidates->0->>'ebayCategoryId' AS category
      FROM ai_listing_draft d JOIN product_master pm ON pm.id = d.product_id
      WHERE pm.tenant_id = ${tenantId} AND pm.sku = 'base-e2e-900000'`);
    expect(draft).toEqual({ generation_source: "rules", title_en: "Arita Ware Small Plate", category: "262998" });

    expect(await drain(ebayWorker.handler)).toEqual({ processed: 1, failed: 0 });
    expect(created.slice(before.created)).toEqual(["base-e2e-900000"]);
    const usage = await db.execute<{ n: string }>(sql`
      SELECT coalesce(sum("count"), 0)::text AS n FROM usage_counters WHERE tenant_id = ${tenantId} AND metric = 'ai_generation_daily'`);
    expect(Number(usage[0]!.n)).toBe(before.ai);
  }, 5 * 60_000);

  it("an item with variations is never listed: it waits for the seller with the reason (decision 108)", async () => {
    const createdBefore = created.length;
    withVariations.add("base-e2e-900001");
    await upsertProduct(db, tenantId, { ...baseItem(900_001, "有田焼 小皿"), descriptionHtml: "<p>未使用品です。</p>" }, true);
    await dispatchPendingOutboxJobs(db, getQueueUrls(), tenantId);
    expect(await drain(aiWorker.handler)).toEqual({ processed: 1, failed: 0 });
    expect(await drain(ebayWorker.handler)).toEqual({ processed: 1, failed: 0 });
    expect(created.length).toBe(createdBefore);
    const [listing] = await db.execute<{ status: string; external_id: string | null; last_error: string }>(sql`
      SELECT cl.status, cl.external_id, cl.last_error FROM channel_listings cl JOIN product_master pm ON pm.id = cl.product_id
      WHERE pm.tenant_id = ${tenantId} AND pm.sku = 'base-e2e-900001' AND cl.channel = 'ebay'`);
    expect(listing).toEqual({ status: "pending_approval", external_id: null, last_error: expect.stringContaining("サイズや色") });
  }, 5 * 60_000);

  it("an edit on BASE to an already-published product reaches eBay as an update, never a second listing", async () => {
    // A product that is live on eBay (over the daily AI limit, not every index got that far).
    const [live] = await db.execute<{ sku: string }>(sql`
      SELECT pm.sku FROM channel_listings cl JOIN product_master pm ON pm.id = cl.product_id
      WHERE cl.tenant_id = ${tenantId} AND cl.channel = 'ebay' AND cl.status = 'published' ORDER BY pm.sku LIMIT 1`);
    const i = Number(live!.sku.replace("base-e2e-", ""));
    const createdBefore = created.length;
    await upsertProduct(db, tenantId, { ...baseItem(i, "手作りの陶器カップ 改訂版"), updatedAt: new Date(Date.UTC(2026, 11, 2)) }, true);
    await dispatchPendingOutboxJobs(db, getQueueUrls(), tenantId);

    // Bounded: the update may wait for a regenerated draft, but must converge.
    for (let round = 0; round < 5; round++) {
      // Skip the retry backoff for this product only (others may be waiting for tomorrow's AI quota).
      await db.execute(sql`
        UPDATE jobs SET available_at = now() WHERE status = 'pending' AND payload->>'productId' =
          (SELECT id::text FROM product_master WHERE tenant_id = ${tenantId} AND sku = ${`base-e2e-${i}`})`);
      const a = await drain(aiWorker.handler);
      const e = await drain(ebayWorker.handler);
      if (a.processed + a.failed + e.processed + e.failed === 0) break;
    }

    expect(created.length).toBe(createdBefore);
    if (N > getPlanLimits("business").maxAiGenerationsPerDay) {
      // Today's AI limit is used up: the regenerated draft (and so the update) waits for the
      // reset. The listing must stay live and untouched meanwhile.
      expect(updated).not.toContain(`base-e2e-${i}`);
    } else {
      expect(updated).toContain(`base-e2e-${i}`);
    }
    const [listing] = await db.execute<{ status: string }>(sql`
      SELECT cl.status FROM channel_listings cl JOIN product_master pm ON pm.id = cl.product_id
      WHERE pm.tenant_id = ${tenantId} AND pm.sku = ${`base-e2e-${i}`} AND cl.channel = 'ebay'`);
    expect(listing!.status).toBe("published");
    const [product] = await db.execute<{ status: string }>(sql`
      SELECT status FROM product_master WHERE tenant_id = ${tenantId} AND sku = ${`base-e2e-${i}`}`);
    expect(product!.status).toBe("active");
  }, 5 * 60_000);

  it("a listing ended on eBay goes back only when the seller asks, though nothing about it changed (decision 111)", async () => {
    const sku = "base-e2e-900000";
    const [p] = await db.execute<{ id: string }>(sql`SELECT id FROM product_master WHERE tenant_id = ${tenantId} AND sku = ${sku}`);
    const listing = async () =>
      (await db.execute<{ status: string; external_id: string | null }>(sql`
        SELECT status, external_id FROM channel_listings WHERE product_id = ${p!.id} AND channel = 'ebay'`))[0];
    // As the daily check records it (inventory-diff-check's markListingEnded, tested there).
    await db.execute(sql`
      UPDATE channel_listings SET status = 'delisted', external_id = NULL, last_synced_price_jpy = NULL, last_synced_price_usd_cents = NULL
      WHERE product_id = ${p!.id} AND channel = 'ebay'`);
    const createdBefore = created.length;
    const updatedBefore = updated.length;

    // An update queued before the ending was found: nothing to update, no failure.
    await enqueue(getQueueUrls().ebaySync, { type: "ebay_update", tenantId, productId: p!.id });
    expect(await drain(ebayWorker.handler)).toEqual({ processed: 1, failed: 0 });
    // The shop is polled again, with auto-publish on.
    await upsertProduct(db, tenantId, { ...baseItem(900_000, "有田焼 小皿"), descriptionHtml: "<p>未使用品です。</p>" }, true);
    await dispatchPendingOutboxJobs(db, getQueueUrls(), tenantId);
    await drain(aiWorker.handler);
    await drain(ebayWorker.handler);
    expect({ created: created.length, updated: updated.length }).toEqual({ created: createdBefore, updated: updatedBefore });
    expect(await listing()).toEqual({ status: "delisted", external_id: null });

    // The seller presses 「eBay にもう一度出す」: the same content, listed a second time on purpose.
    await enqueue(getQueueUrls().ebaySync, { type: "ebay_publish", tenantId, productId: p!.id });
    expect(await drain(ebayWorker.handler)).toEqual({ processed: 1, failed: 0 });
    expect(created.slice(createdBefore)).toEqual([sku]);
    expect(await listing()).toEqual({ status: "published", external_id: sku });
  }, 5 * 60_000);

  it("a price-only edit on BASE reaches eBay at once, repriced, with no AI regeneration", async () => {
    // A live listing of the synthetic catalog other than the one the previous test edited.
    const [live] = await db.execute<{ sku: string }>(sql`
      SELECT pm.sku FROM channel_listings cl JOIN product_master pm ON pm.id = cl.product_id
      WHERE cl.tenant_id = ${tenantId} AND cl.channel = 'ebay' AND cl.status = 'published' AND pm.sku <> 'base-e2e-900000'
      ORDER BY pm.sku DESC LIMIT 1`);
    const i = Number(live!.sku.replace("base-e2e-", ""));
    const before = baseItem(i);
    const aiBefore = aiCalls;
    const createdBefore = created.length;

    // +10%: inside the price-anomaly gate's tolerance.
    const newPrice = Math.round(before.priceJpy * 1.1);
    await upsertProduct(db, tenantId, { ...before, priceJpy: newPrice, updatedAt: new Date(Date.UTC(2026, 11, 3)) }, true);
    await dispatchPendingOutboxJobs(db, getQueueUrls(), tenantId);
    const e = await drain(ebayWorker.handler);

    expect(e).toEqual({ processed: 1, failed: 0 });
    expect(aiCalls).toBe(aiBefore); // no regeneration, so the AI limit can't delay it
    expect(created.length).toBe(createdBefore);
    // V15: priced by the formula for the new yen price (the AI's 24.5 is never used).
    const bands = computePriceBands(PROFIT_POLICY, { priceJpy: newPrice, costJpy: null, intlShipping: { jpy: INTL_SHIPPING_JPY }, domesticShippingJpy: null }, fxNow());
    if (!bands.ok) throw new Error(bands.reasons.join(","));
    expect(updatedPrices.get(live!.sku)).toBe(bands.bands.targetUsdCents / 100);
    const [row] = await db.execute<{ status: string; last_synced_price_jpy: number }>(sql`
      SELECT cl.status, cl.last_synced_price_jpy FROM channel_listings cl JOIN product_master pm ON pm.id = cl.product_id
      WHERE pm.tenant_id = ${tenantId} AND pm.sku = ${live!.sku} AND cl.channel = 'ebay'`);
    expect(row).toEqual({ status: "published", last_synced_price_jpy: newPrice });
  }, 5 * 60_000);

  it("an update waits while eBay is not answering, spends no attempt, and goes once it answers", async () => {
    const [live] = await db.execute<{ sku: string; product_id: string }>(sql`
      SELECT pm.sku, pm.id AS product_id FROM channel_listings cl JOIN product_master pm ON pm.id = cl.product_id
      WHERE cl.tenant_id = ${tenantId} AND cl.channel = 'ebay' AND cl.status = 'published' AND pm.sku <> 'base-e2e-900000'
        AND cl.last_synced_price_jpy = pm.price_jpy ORDER BY pm.sku DESC LIMIT 1`);
    const { sku, product_id: productId } = live!;
    await db.execute(sql`UPDATE inventory_master SET version = version + 1 WHERE product_id = ${productId}`);
    for (let i = 0; i < 3; i++) {
      await db.execute(sql`
        INSERT INTO sync_errors (tenant_id, channel, error_code, error_message) VALUES (${tenantId}, 'ebay', 'e2e_outage', 'eBay API error 503: unavailable')`);
    }
    const sentBefore = updated.length;
    await enqueue(getQueueUrls().ebaySync, { type: "ebay_update", tenantId, productId });
    // Looked at again and again during the outage: more often than the five attempts a job has.
    for (let i = 0; i < 6; i++) {
      expect(await drain(ebayWorker.handler)).toEqual({ processed: 0, failed: 0 });
      const [job] = await db.execute<{ status: string; attempts: number; later: boolean }>(sql`
        SELECT status, attempts, available_at > now() + interval '4 minutes' AS later FROM jobs
        WHERE payload->>'productId' = ${productId} AND status <> 'completed'`);
      expect(job).toEqual({ status: "pending", attempts: 0, later: true });
      await db.execute(sql`UPDATE jobs SET available_at = now() WHERE status = 'pending' AND payload->>'productId' = ${productId}`);
    }
    expect(updated.length).toBe(sentBefore);

    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id = ${tenantId} AND error_code = 'e2e_outage'`);
    expect(await drain(ebayWorker.handler)).toEqual({ processed: 1, failed: 0 });
    expect(updated.slice(sentBefore)).toEqual([sku]);
  }, 5 * 60_000);

  it("an update eBay refuses leaves the listing live and its stock right: a later sale on BASE still reaches it", async () => {
    const [live] = await db.execute<{ sku: string; product_id: string }>(sql`
      SELECT pm.sku, pm.id AS product_id FROM channel_listings cl JOIN product_master pm ON pm.id = cl.product_id
      WHERE cl.tenant_id = ${tenantId} AND cl.channel = 'ebay' AND cl.status = 'published' AND pm.sku <> 'base-e2e-900000'
        AND cl.last_synced_price_jpy = pm.price_jpy ORDER BY pm.sku DESC LIMIT 1`);
    const { sku, product_id: productId } = live!;
    const listing = async () =>
      (await db.execute<{ status: string; last_error: string | null }>(sql`
        SELECT status, last_error FROM channel_listings WHERE product_id = ${productId} AND channel = 'ebay'`))[0];
    refusedTitle = sku;
    stockAlone.length = 0;
    // The safety buffer is worked out from past sales when the stock is sent.
    await db.execute(sql`UPDATE inventory_master SET quantity = 4, version = version + 1 WHERE product_id = ${productId}`);
    await enqueue(getQueueUrls().ebaySync, { type: "ebay_update", tenantId, productId });
    expect(await drain(ebayWorker.handler)).toEqual({ processed: 0, failed: 1 });
    expect(await listing()).toEqual({ status: "published", last_error: "The title is not allowed." });
    const [inv] = await db.execute<{ safety_stock_buffer: number }>(sql`SELECT safety_stock_buffer FROM inventory_master WHERE product_id = ${productId}`);
    expect(stockAlone).toEqual([[sku, Math.max(0, 4 - Number(inv!.safety_stock_buffer))]]);

    // Before, the listing was marked "error" here and this sale was never sent to eBay.
    const { outboxJobs } = await applySaleWithOutbox(db, tenantId, productId, 1, {
      channel: "base",
      externalEventId: "e2e-sale-after-refusal",
      otherChannels: ["ebay"],
    });
    expect(outboxJobs.map((j) => j.channel)).toEqual(["ebay"]);

    // The next update that goes through clears the reason.
    refusedTitle = null;
    await db.execute(sql`UPDATE jobs SET available_at = now() WHERE status = 'pending' AND payload->>'productId' = ${productId}`);
    expect(await drain(ebayWorker.handler)).toEqual({ processed: 1, failed: 0 });
    expect(await listing()).toEqual({ status: "published", last_error: null });
  }, 5 * 60_000);
});

describe.skipIf(!DATABASE_URL)("plan product limit with page-batched import (real Postgres)", () => {
  let db: Db;
  let tenantId: string;

  beforeAll(async () => {
    db = getDb();
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO tenants (name, plan, status) VALUES ('pipeline-e2e-quota', 'free', 'active') RETURNING id`,
    );
    tenantId = row!.id;
  }, 60_000);

  afterAll(async () => {
    if (tenantId) await deleteTenant(db, tenantId);
  }, 60_000);

  it("two overlapping polls of new products stop at exactly the limit, with one error row per refused page", async () => {
    const limit = getPlanLimits("free").maxProducts;
    const pageA = Array.from({ length: 15 }, (_, k) => baseItem(100_000 + k));
    const pageB = Array.from({ length: 15 }, (_, k) => baseItem(200_000 + k));

    await Promise.all([upsertProducts(db, tenantId, pageA, true), upsertProducts(db, tenantId, pageB, true)]);

    expect(await count(db, sql`SELECT count(*) AS n FROM product_master WHERE tenant_id = ${tenantId}`)).toBe(limit);
    expect(await count(db, sql`SELECT count(*) AS n FROM inventory_master WHERE tenant_id = ${tenantId}`)).toBe(limit);
    expect(await count(db, sql`SELECT count(*) AS n FROM sync_jobs WHERE tenant_id = ${tenantId} AND type = 'ai_generate'`)).toBe(limit);
    const errors = await db.execute<{ payload: { skus: string[] } }>(
      sql`SELECT payload FROM sync_errors WHERE tenant_id = ${tenantId} AND error_code = 'product_quota_exceeded'`,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]!.payload.skus).toHaveLength(30 - limit);

    // Re-polling the same pages changes nothing for the admitted products and refuses the rest again.
    await upsertProducts(db, tenantId, [...pageA, ...pageB], true);
    expect(await count(db, sql`SELECT count(*) AS n FROM product_master WHERE tenant_id = ${tenantId}`)).toBe(limit);
  });

  it("the same item twice in one page is created once", async () => {
    const [row] = await db.execute<{ id: string }>(
      sql`INSERT INTO tenants (name, plan, status) VALUES ('pipeline-e2e-dup', 'standard', 'active') RETURNING id`,
    );
    const dupTenant = row!.id;
    try {
      await upsertProducts(db, dupTenant, [baseItem(300_000), baseItem(300_000)], true);
      expect(await count(db, sql`SELECT count(*) AS n FROM product_master WHERE tenant_id = ${dupTenant}`)).toBe(1);
    } finally {
      await deleteTenant(db, dupTenant);
    }
  });
});
