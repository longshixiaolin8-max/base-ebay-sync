import { DEFAULT_AUTO_PUBLISH_POLICY } from "@ai-ec/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getAutoPublishedToday, getAutoPublishPolicy, setAutoPublishPolicy, tryReserveAutoPublishSlot } from "./auto-publish.js";
import { createDbClient, type Database } from "./client.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("auto-publish policy and daily cap (real Postgres)", () => {
  let db: Database;
  let tenantId: string;

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    const [row] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('auto-publish-test') RETURNING id`);
    tenantId = row!.id;
  });
  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM usage_counters WHERE tenant_id IN (SELECT id FROM tenants WHERE name = 'auto-publish-test')`);
    await db.execute(sql`DELETE FROM tenants WHERE name = 'auto-publish-test'`);
  });

  it("defaults to off for a tenant that never configured it", async () => {
    expect(await getAutoPublishPolicy(db, tenantId)).toEqual(DEFAULT_AUTO_PUBLISH_POLICY);
  });

  it("round-trips a policy and refuses an invalid one", async () => {
    const policy = { ...DEFAULT_AUTO_PUBLISH_POLICY, enabled: true, acknowledgedListingFees: true, maxPerDay: 3 };
    await setAutoPublishPolicy(db, tenantId, policy);
    expect(await getAutoPublishPolicy(db, tenantId)).toEqual(policy);
    await expect(setAutoPublishPolicy(db, tenantId, { ...policy, acknowledgedListingFees: false })).rejects.toThrow();
  });

  it("never exceeds the daily cap under concurrency", async () => {
    const now = new Date("2026-12-08T03:00:00Z");
    const results = await Promise.all(Array.from({ length: 50 }, () => tryReserveAutoPublishSlot(db, tenantId, 7, now)));
    expect(results.filter(Boolean)).toHaveLength(7);
    expect(await getAutoPublishedToday(db, tenantId, now)).toBe(7);
  });
});
