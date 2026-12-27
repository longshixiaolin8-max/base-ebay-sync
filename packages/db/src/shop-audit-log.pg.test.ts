import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { auditLog } from "./schema.js";
import { listShopAuditLog } from "./shop-audit-log.js";

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "shop-audit-log-test";

describe.skipIf(!DATABASE_URL)("listShopAuditLog (real Postgres)", () => {
  let db: Database;
  let shop: string;
  let other: string;
  const clear = async () => {
    await db.delete(auditLog).where(eq(auditLog.entityId, NAME));
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
  };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    const made = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}), (${NAME}) RETURNING id`);
    [shop, other] = [made[0]!.id, made[1]!.id];
    const entry = (tenantId: string | null, action: string, minutesAgo: number, actor = "x") => ({ tenantId, actor, action, entityType: "t", entityId: NAME, createdAt: new Date(Date.now() - minutesAgo * 60_000) });
    await db.insert(auditLog).values([
      entry(shop, "first", 3),
      entry(shop, "second", 2),
      entry(other, "theirs", 1),
      entry(null, "password_reset", 0, "password-reset:someone@example.com"),
      entry(null, "dlq_redrive_started", 0),
    ]);
  });
  afterAll(async () => {
    if (!db) return;
    expect(await db.select().from(auditLog).where(inArray(auditLog.tenantId, [shop, other]))).toHaveLength(3);
    await clear();
    await db.$client.end();
  });

  it("shows a shop its own records, newest first, and never another shop's or the platform's", async () => {
    expect((await listShopAuditLog(db, shop)).map((e) => e.action)).toEqual(["second", "first"]);
    expect((await listShopAuditLog(db, shop, 1)).map((e) => e.action)).toEqual(["second"]);
    expect(JSON.stringify(await listShopAuditLog(db, other))).not.toContain("someone@example.com");
  });
});
