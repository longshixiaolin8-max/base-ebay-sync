import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** A list that shows 200 rows chooses them from everything the shop has, not from its newest 200 (decision 246). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "cut-lists-test";
let db: Database;

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  emitSecurityDenialMetric: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("lists of 200 rows (real Postgres)", () => {
  let tenant: string;
  let other: string;
  const clear = async () => {
    for (const t of ["sync_jobs", "ai_listing_draft", "audit_log", "product_master"]) await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };
  async function get(path: string, query: Record<string, string> = {}) {
    const event = { version: "2.0", rawPath: path, rawQueryString: "", queryStringParameters: query, headers: { authorization: `Bearer ${tenant}` }, requestContext: { http: { method: "GET", path, sourceIp: "0.0.0.0" } } };
    const res = (await handler(event as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body ?? "{}");
  }
  const titles = (res: { drafts: Array<{ title: string }> }) => res.drafts.map((d) => d.title);

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    const made = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, plan, status) VALUES (${NAME}, 'pro', 'active'), (${NAME}, 'pro', 'active') RETURNING id`);
    [tenant, other] = [made[0]!.id, made[1]!.id];
    // Number 1 is the oldest, 230 the newest; one a minute. Each was drafted twice, and only the first text is called "Old".
    for (const shop of [tenant, other]) {
      await db.execute(sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, status, images, updated_at)
        SELECT ${shop}, 'base-' || (100000000 + n), 'base', '見本' || n || '番', 1000, 'h', 'ai_generated', '["https://x.example/1.jpg","https://x.example/2.jpg"]', now() - (231 - n) * interval '1 minute'
        FROM generate_series(1, 230) n`);
      await db.execute(sql`INSERT INTO ai_listing_draft (tenant_id, product_id, source_content_hash, title_en, description_html_en, category_candidates, item_specifics, confidence_flags, condition, needs_human_review, created_at)
        SELECT p.tenant_id, p.id, CASE WHEN p.title = '見本2番' THEN 'before' ELSE 'h' END, CASE v WHEN 1 THEN 'Old ' ELSE 'Sample ' END || p.title, '<p>x</p>', '[{"ebayCategoryId":"1","label":"Rings"}]', '{}', '{"brand":"confirmed"}', 'NEW',
          v = 1 OR p.title = '見本3番', p.updated_at - (2 - v) * interval '10 days'
        FROM product_master p, generate_series(1, 2) v WHERE p.tenant_id = ${shop}`);
      await db.execute(sql`INSERT INTO sync_jobs (tenant_id, type, idempotency_key, payload, status, updated_at)
        SELECT ${shop}, 'ebay_update', 'k' || n, '{}', CASE n WHEN 1 THEN 'failed' WHEN 2 THEN 'pending' ELSE 'completed' END, now() - (231 - n) * interval '1 minute'
        FROM generate_series(1, 230) n`);
    }
  });
  afterAll(async () => {
    if (!db) return;
    await clear();
    await db.$client.end();
  });

  it("shows the work that failed behind 200 newer pieces, and says how many there are of each", async () => {
    const { jobs, counts } = await get("/admin/sync/jobs");
    expect(jobs.filter((j: { status: string }) => j.status === "failed").map((j: { idempotencyKey: string }) => j.idempotencyKey)).toEqual(["k1"]);
    expect(jobs.filter((j: { status: string }) => j.status === "pending")).toHaveLength(1);
    expect(jobs).toHaveLength(202);
    expect(jobs[0].idempotencyKey).toBe("k230");
    expect(counts).toEqual({ all: 230, failed: 1, pending: 1, completed: 228 });
    expect((await get("/admin/sync/jobs", { status: "failed" })).jobs).toHaveLength(1);
  });

  it("searches every product waiting for approval, not the newest 200", async () => {
    expect(titles(await get("/admin/drafts", { q: "見本1番" }))).toEqual(["見本1番"]);
    expect(titles(await get("/admin/drafts", { q: "sample 見本1番" }))).toEqual(["見本1番"]);
    // Only the newest text of a product counts, for the words and for the review mark.
    expect(titles(await get("/admin/drafts", { q: "old" }))).toEqual([]);
    expect(titles(await get("/admin/drafts", { status: "needs_review" }))).toEqual(["見本3番"]);
  });

  it("starts with the oldest when asked to, and says how many there are in all", async () => {
    const oldest = await get("/admin/drafts", { sort: "created_asc" });
    expect(titles(oldest).slice(0, 2)).toEqual(["見本1番", "見本2番"]);
    const newest = await get("/admin/drafts");
    expect(titles(newest)[0]).toBe("見本230番");
    expect([newest.drafts.length, newest.total]).toEqual([200, 230]);
    expect((await get("/admin/drafts", { q: "見本1番" })).total).toBe(1);
    expect((await get("/admin/drafts", { q: "ありません" })).total).toBe(0);
  });

  it("still tells a text written before BASE changed, and sends one photo", async () => {
    const [changed] = (await get("/admin/drafts", { q: "見本2番" })).drafts.filter((d: { title: string }) => d.title === "見本2番");
    expect(changed).toMatchObject({ sourceMismatch: true, categoryLabel: "Rings", images: ["https://x.example/1.jpg"], confidenceScore: 100 });
    expect((await get("/admin/drafts", { q: "見本1番" })).drafts[0]).toMatchObject({ sourceMismatch: false, images: ["https://x.example/1.jpg"] });
  });

  it("counts the products waiting without reading them all (the last step of the first settings)", async () => {
    const page = await get("/admin/products/list", { view: "catalog", status: "ai_generated", limit: "1" });
    expect([page.total, page.products.length]).toEqual([230, 1]);
  });
});
