import { BASE_API_QUOTA } from "@ai-ec/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addApiUsage, markApiQuotaSpent, pruneApiRateCounters, readApiUsage } from "./api-rate.js";
import { createDbClient, type Database } from "./client.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("api rate counters (real Postgres)", () => {
  let db: Database;
  const scope = `base:test-${Date.now()}`;
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  afterAll(async () => {
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE ${`${scope}%`}`);
    await db.$client.end();
  });

  it("adds calls to the hour and the JST day, and starts a new hour from zero", async () => {
    const t = new Date("2026-12-15T08:10:00Z");
    await addApiUsage(db, scope, 30, t);
    await Promise.all([addApiUsage(db, scope, 5, t), addApiUsage(db, scope, 7, t)]);
    expect(await readApiUsage(db, scope, t)).toEqual({ hour: 42, day: 42 });
    const nextHour = new Date("2026-12-15T09:00:00Z");
    await addApiUsage(db, scope, 1, nextHour);
    expect(await readApiUsage(db, scope, nextHour)).toEqual({ hour: 1, day: 43 });
    // 15:00 UTC is JST midnight: a new day.
    expect(await readApiUsage(db, scope, new Date("2026-12-15T15:00:00Z"))).toEqual({ hour: 0, day: 0 });
  });

  it("records a quota the provider reported as spent, never lowering a count", async () => {
    const t = new Date("2026-12-15T10:30:00Z");
    await markApiQuotaSpent(db, scope, "hour", BASE_API_QUOTA, t);
    expect((await readApiUsage(db, scope, t)).hour).toBe(5_000);
    await markApiQuotaSpent(db, scope, "day", BASE_API_QUOTA, t);
    expect((await readApiUsage(db, scope, t)).day).toBe(100_000);
  });

  it("prunes old windows", async () => {
    await addApiUsage(db, scope, 1, new Date("2026-12-01T00:00:00Z"));
    expect(await pruneApiRateCounters(db, new Date("2026-12-15T00:00:00Z"))).toBeGreaterThanOrEqual(2);
  });
});
