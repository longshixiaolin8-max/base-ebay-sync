import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sent: { to: string; subject: string; bodyText: string }[] = [];
let failSend = false;
vi.mock("./email.js", () => ({
  sendEmail: async (input: { to: string; subject: string; bodyText: string }) => {
    if (failSend) throw new Error("Resend rejected the send");
    sent.push(input);
  },
}));
vi.mock("./observability.js", async () => {
  const { syncErrors } = await import("@ai-ec/db");
  return {
    recordSyncError: async (db: Database, e: Record<string, unknown>) => {
      await db.insert(syncErrors).values({
        tenantId: e.tenantId as string,
        channel: e.channel as string,
        productId: e.productId as string,
        errorCode: e.errorCode as string,
        errorMessage: e.errorMessage as string,
        payload: e.payload as Record<string, unknown>,
      });
    },
  };
});

const { alertDoubleSale, doubleSaleEmail } = await import("./double-sale-alert.js");

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "double-sale-alert-test";

describe.skipIf(!DATABASE_URL)("同時に売れたときの知らせ (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let productId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, contact_email) VALUES (${NAME}, 'shop@example.com') RETURNING id`))[0]!.id;
    productId = (
      await db.execute<{ id: string }>(
        sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, images, status, content_hash)
            VALUES (${tenantId}, 'base-1', 'base', 'シルバー ブレスレット', 9800, '[]'::jsonb, 'sold_out', 'h') RETURNING id`,
      )
    )[0]!.id;
  });
  beforeEach(async () => {
    sent.length = 0;
    failSend = false;
    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`UPDATE tenants SET notification_preferences = NULL WHERE id = ${tenantId}`);
  });
  afterAll(async () => {
    await db.execute(sql`DELETE FROM sync_errors WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM product_master WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
    await db.$client.end();
  });

  const sale = (orderId: string, channel = "ebay") => ({ tenantId, productId, channel, externalOrderId: orderId, quantitySold: 1, occurredAt: new Date("2026-12-22T03:00:00Z") });
  const records = async () =>
    db.execute<{ channel: string; product_id: string }>(sql`SELECT channel, product_id FROM sync_errors WHERE tenant_id = ${tenantId} AND error_code = 'possible_double_sale'`);

  it("records the sale and emails the shop with the product, the later order and what to do", async () => {
    expect(await alertDoubleSale(db, sale("12-34567-89012"))).toEqual({ recorded: true, emailed: true });

    expect(await records()).toEqual([{ channel: "ebay", product_id: productId }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("shop@example.com");
    expect(sent[0]!.subject).toContain("両方で売れました");
    expect(sent[0]!.bodyText).toContain("シルバー ブレスレット(商品コード base-1)");
    expect(sent[0]!.bodyText).toContain("後から入った注文: eBay の注文 12-34567-89012");
    expect(sent[0]!.bodyText).toContain("BASE の注文を取り消して");
  });

  it("does nothing the second time for the same order (the queue can deliver a sale twice)", async () => {
    await alertDoubleSale(db, sale("o-1"));
    expect(await alertDoubleSale(db, sale("o-1"))).toEqual({ recorded: false, emailed: false });
    expect(await records()).toHaveLength(1);
    expect(sent).toHaveLength(1);

    // A different order of the same product is its own case.
    await alertDoubleSale(db, sale("o-2", "base"));
    expect(await records()).toHaveLength(2);
    expect(sent).toHaveLength(2);
  });

  it("tells of every product of one order, not only the first", async () => {
    const [other] = await db.execute<{ id: string }>(
      sql`INSERT INTO product_master (tenant_id, sku, source_channel, title, price_jpy, images, status, content_hash)
          VALUES (${tenantId}, 'base-2', 'base', 'リング', 5000, '[]'::jsonb, 'sold_out', 'h2') RETURNING id`,
    );
    await alertDoubleSale(db, sale("o-5", "base"));
    expect(await alertDoubleSale(db, { ...sale("o-5", "base"), productId: other!.id })).toEqual({ recorded: true, emailed: true });
    expect(sent[1]!.bodyText).toContain("リング");
  });

  it("says how many are missing when only part of the order is", async () => {
    await alertDoubleSale(db, { ...sale("o-6"), quantitySold: 3, short: 1 });
    expect(sent[0]!.subject).toContain("在庫より多く売れました");
    expect(sent[0]!.bodyText).toContain("3個の注文に対して、1個足りません");
    const [row] = await db.execute<{ payload: object }>(sql`SELECT payload FROM sync_errors WHERE tenant_id = ${tenantId}`);
    expect(row!.payload).toMatchObject({ quantitySold: 3, short: 1 });
  });

  it("keeps the record but sends no email when the shop turned the inventory alert off", async () => {
    await db.execute(sql`UPDATE tenants SET notification_preferences = '{"inventoryDiffAlert": false}'::jsonb WHERE id = ${tenantId}`);
    expect(await alertDoubleSale(db, sale("o-3"))).toEqual({ recorded: true, emailed: false });
    expect(await records()).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it("a failed send never fails the sale; the record stays", async () => {
    failSend = true;
    expect(await alertDoubleSale(db, sale("o-4"))).toEqual({ recorded: true, emailed: false });
    expect(await records()).toHaveLength(1);
  });

  it("links to the app only when its address is known", () => {
    const base = { shopName: "テスト店", productTitle: "t", sku: "s", channel: "base", externalOrderId: "x" };
    expect(doubleSaleEmail({ ...base, appUrl: "https://app.example" }).bodyText).toContain("https://app.example/sync-errors/");
    expect(doubleSaleEmail({ ...base, appUrl: null }).bodyText).not.toContain("管理画面: ");
    expect(doubleSaleEmail({ ...base, appUrl: null }).bodyText).toContain("後から入った注文: BASE の注文 x");
  });
});
