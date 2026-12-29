import { randomBytes } from "node:crypto";
import type { ChannelAdapter } from "@ai-ec/core";
import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getValidAccessToken, saveOAuthToken } from "./secrets.js";

/** A shop's login renewed by two runs at once: the site takes each renewal key a single time. */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "renew-at-once-test";

describe.skipIf(!DATABASE_URL)("renewing a shop's login (real Postgres)", () => {
  let db: Database;
  let tenant: string;
  let current: string;
  let renewals: number;
  const soon = () => new Date(Date.now() + 60_000);
  const refreshToken = vi.fn(async (token: string) => {
    if (token !== current) throw new Error("invalid_grant");
    current = `r${++renewals}`;
    const mine = renewals;
    await new Promise((r) => setTimeout(r, 40));
    return { accessToken: `a${mine}`, refreshToken: `r${mine}`, expiresAt: new Date(Date.now() + 3_600_000), scope: null };
  });
  const adapter = { channel: "base", refreshToken } as unknown as ChannelAdapter;
  const clear = () => db.execute(sql`DELETE FROM oauth_connections WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);

  beforeAll(async () => {
    process.env.ENCRYPTION_MASTER_KEY ??= randomBytes(32).toString("base64");
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenant = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    refreshToken.mockClear();
    current = "r0";
    renewals = 0;
    await saveOAuthToken(db, tenant, "base", "shop-1", { accessToken: "a0", refreshToken: "r0", expiresAt: soon(), scope: null });
  });
  afterAll(async () => {
    await clear();
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("renews once, and the others use what it got", async () => {
    const got = await Promise.all(Array.from({ length: 5 }, () => getValidAccessToken(db, tenant, adapter, "shop-1")));
    expect(got).toEqual(["a1", "a1", "a1", "a1", "a1"]);
    expect(refreshToken).toHaveBeenCalledOnce();
    // Kept: the next one needs no renewal at all.
    expect(await getValidAccessToken(db, tenant, adapter, "shop-1")).toBe("a1");
    expect(refreshToken).toHaveBeenCalledOnce();
  });

  it("keeps the login as it was when the site does not renew it, and the next one tries again", async () => {
    refreshToken.mockRejectedValueOnce(new Error("BASE is down"));
    await expect(getValidAccessToken(db, tenant, adapter, "shop-1")).rejects.toThrow("BASE is down");
    expect(await getValidAccessToken(db, tenant, adapter, "shop-1")).toBe("a1");
  });
});
