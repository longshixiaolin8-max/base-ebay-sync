import { createDbClient, productMaster, type Database } from "@ai-ec/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listKey, storedListKey } from "./list-key.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "list-key-test";

/** The database must work out the same key as this service, or every product reads as changed. */
describe.skipIf(!DATABASE_URL)("storedListKey (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  const photos = (n: number) => Array.from({ length: n }, (_, i) => `https://img.example/${i}/写真.jpg?a=1&b="2"`);

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    const rows = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`);
    tenantId = rows[0]!.id;
  });
  afterAll(async () => {
    if (!db) return;
    await db.delete(productMaster).where(eq(productMaster.tenantId, tenantId));
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it.each([
    ["20 photos", { title: "リング", descriptionHtml: "説明", priceJpy: 5000, images: photos(20) }],
    ["5 photos", { title: "リング", descriptionHtml: "説明", priceJpy: 5000, images: photos(5) }],
    ["no photo and no text", { title: "a", descriptionHtml: "", priceJpy: 0, images: [] }],
    ["line breaks, tabs, quotes, emoji", { title: "💍 'a' \"b\" \\n", descriptionHtml: "一行目\r\n二行目\t<b>&amp;</b>\u2028終", priceJpy: 98600, images: photos(7) }],
  ])("equals the key of the listed item: %s", async (name, item) => {
    await db.insert(productMaster).values({
      tenantId, sku: name, sourceChannel: "base", title: item.title, descriptionJa: item.descriptionHtml, priceJpy: item.priceJpy, images: item.images, contentHash: "h",
    });
    const [row] = await db.select({ key: storedListKey() }).from(productMaster).where(sql`${productMaster.tenantId} = ${tenantId} and ${productMaster.sku} = ${name}`);
    expect(row!.key).toBe(listKey({ ...item, images: item.images.slice(0, 5) }));
    expect(row!.key).not.toBe(listKey({ ...item, priceJpy: item.priceJpy + 1 }));
  });
});
