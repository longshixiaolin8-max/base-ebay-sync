import { createDbClient, englishRewriteState, redriveDeadJobs, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** An English text that cannot be written, however often it is tried (decision 183). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "never-drafted-test";
let db: Database;

const buildRuleDraft = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
  throw new Error("refused");
});
vi.mock("./rule-draft.js", async (original) => ({ ...(await original<typeof import("./rule-draft.js")>()), createTaxonomyClient: async () => null, buildRuleDraft: (...args: unknown[]) => buildRuleDraft(...args) }));
const claimed: { id: string; payload: unknown; attempts: number }[] = [];
vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  // Only this file's own jobs: other files share the queue.
  claimJobs: async () => claimed.splice(0),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("an English text that cannot be written (real Postgres)", () => {
  let tenant: string;
  let product: string;
  const one = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query))[0]!;
  const clear = async () => {
    await db.execute(sql`DELETE FROM jobs WHERE payload ->> 'tenantId' IN (SELECT id::text FROM tenants WHERE name = ${NAME})`);
    for (const t of ["listing_holds", "sync_errors", "channel_listings", "ai_listing_draft", "audit_log", "idempotency_keys", "usage_counters", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  /** A job made `hoursAgo`, dead since `deadHoursAgo`. */
  const deadJob = async (hoursAgo: number, deadHoursAgo: number, type = "ai_generate") =>
    (await one<{ id: string }>(sql`INSERT INTO jobs (type, payload, status, attempts, created_at, updated_at)
      VALUES (${type}, ${JSON.stringify({ type: "ai_generate", tenantId: tenant, productId: product })}::jsonb, 'dead', 5, now() - ${hoursAgo}::float8 * interval '1 hour', now() - ${deadHoursAgo}::float8 * interval '1 hour') RETURNING id`)).id;
  const status = async (id: string) => (await one<{ status: string }>(sql`SELECT status FROM jobs WHERE id = ${id}`)).status;
  const state = () => englishRewriteState(db, tenant, product, "h");
  const notices = () => db.execute<{ m: string; resolved: boolean }>(sql`SELECT error_message AS m, resolved FROM sync_errors WHERE tenant_id = ${tenant} ORDER BY created_at`);
  const run = async (id: string) => {
    claimed.push({ id, payload: { type: "ai_generate", tenantId: tenant, productId: product }, attempts: 0 });
    return handler();
  };

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  beforeEach(async () => {
    claimed.length = 0;
    await clear();
    tenant = (await one<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active') RETURNING id`)).id;
    product = (await one<{ id: string }>(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, price_jpy, content_hash, status) VALUES (${tenant}, 'base-100000001', 'base', '見本の腕輪', '見本です。', 10000, 'h', 'active') RETURNING id`)).id;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("is tried again after twice the time each time, for three days", async () => {
    const type = NAME; // of its own: other files' failed jobs stay as they are
    const [justDied, waited, soon, tooOld] = [await deadJob(1, 0, type), await deadJob(1, 0.6, type), await deadJob(40, 10, type), await deadJob(80, 41, type)];
    await redriveDeadJobs(db, type, undefined, { easeOff: true });
    expect([await status(justDied), await status(waited), await status(soon), await status(tooOld)]).toEqual(["dead", "pending", "dead", "dead"]);
  });

  it("is on its way while it will be tried again, and waits for the seller after that", async () => {
    expect(await state()).toBeNull();
    const id = await deadJob(1, 0);
    expect(await state()).toBe("queued");
    await db.execute(sql`UPDATE jobs SET created_at = now() - interval '4 days' WHERE id = ${id}`);
    expect(await state()).toBe("held");
    await db.execute(sql`UPDATE jobs SET status = 'completed' WHERE id = ${id}`);
    expect(await state()).toBeNull();
  });

  it("is said once, with the latest reason, and again after the seller tried it again", async () => {
    const id = await deadJob(1, 0);
    await run(id);
    buildRuleDraft.mockRejectedValueOnce(new Error("busy"));
    await run(id);
    expect([...(await notices())]).toEqual([{ m: "busy", resolved: false }]);
    await db.execute(sql`UPDATE sync_errors SET resolved = true WHERE tenant_id = ${tenant}`);
    await run(id);
    expect([...(await notices())].map((n) => n.resolved)).toEqual([true, false]);
  });

  it("is not written once more by an earlier failed try after one went through", async () => {
    const [earlier, other] = [await deadJob(5, 1), await deadJob(5, 1)];
    await db.execute(sql`UPDATE jobs SET payload = jsonb_set(payload, '{productId}', '"another"') WHERE id = ${other}`);
    buildRuleDraft.mockResolvedValueOnce({ ok: false, gaps: ["condition"], missingAspects: [], categoryId: null, analysis: {} });
    const now = await deadJob(0, 0);
    expect(await run(now)).toMatchObject({ processed: 1 });
    expect([await status(earlier), await status(other)]).toEqual(["completed", "dead"]);
  });
});
