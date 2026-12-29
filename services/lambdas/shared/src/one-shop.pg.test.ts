import { randomBytes } from "node:crypto";
import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listConnectedAccountIds, saveOnlyOAuthToken } from "./secrets.js";

/** One contract, one BASE shop: stock goes to "the connected shop" (decision 267). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAMES = ["one-shop-test-a", "one-shop-test-b"];
const login = { accessToken: "a", refreshToken: "r", expiresAt: new Date("2030-01-01T00:00:00Z"), scope: null };

describe.skipIf(!DATABASE_URL)("connecting a BASE shop (real Postgres)", () => {
  let db: Database;
  let a: string;
  let b: string;
  const clear = () => db.execute(sql`DELETE FROM oauth_connections WHERE tenant_id IN (SELECT id FROM tenants WHERE name IN (${NAMES[0]}, ${NAMES[1]}))`);
  const save = (tenant: string, shop: string, channel = "base") => saveOnlyOAuthToken(db, tenant, channel, shop, login);

  beforeAll(async () => {
    process.env.ENCRYPTION_MASTER_KEY ??= randomBytes(32).toString("base64");
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name IN (${NAMES[0]}, ${NAMES[1]})`);
    [a, b] = await Promise.all(NAMES.map(async (n) => (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${n}) RETURNING id`))[0]!.id)) as [string, string];
  });
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name IN (${NAMES[0]}, ${NAMES[1]})`);
  });

  it("refuses a second shop and keeps the first, which can log in again", async () => {
    expect(await save(a, "shop-1")).toBe(true);
    expect(await save(a, "shop-2")).toBe(false);
    expect(await listConnectedAccountIds(db, a, "base")).toEqual(["shop-1"]);
    expect(await save(a, "shop-1")).toBe(true);
  });

  it("counts only this contract's shops on this site", async () => {
    expect(await save(b, "shop-9")).toBe(true);
    expect(await save(a, "seller-1", "ebay")).toBe(true);
    expect(await save(a, "shop-2")).toBe(true);
  });

  it("lets one in when two shops are connected at the same moment", async () => {
    const saved = await Promise.all(["shop-1", "shop-2", "shop-3"].map((s) => save(a, s)));
    expect(saved.filter(Boolean)).toHaveLength(1);
    expect(await listConnectedAccountIds(db, a, "base")).toHaveLength(1);
  });
});
