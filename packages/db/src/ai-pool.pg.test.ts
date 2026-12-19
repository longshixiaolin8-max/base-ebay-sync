import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markAiPoolSpent, readAiPoolUsage, releaseAiPoolRequest, takeAiPoolRequest } from "./ai-pool.js";
import { createDbClient, type Database } from "./client.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("Gemini free pool counters (real Postgres)", () => {
  let db: Database;
  const t = new Date("2001-02-03T09:30:00Z"); // a day no real counter uses
  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE 'aiq:%' AND window_start < '2002-01-01'`);
  });
  afterAll(async () => {
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE 'aiq:%' AND window_start < '2002-01-01'`);
    await db.$client.end();
  });

  it("holds the Free plan to its share of a model and paying plans to the whole quota", async () => {
    const model = "gemini-3.1-flash-lite";
    await db.execute(sql`INSERT INTO api_rate_counters (scope, window_start, calls) VALUES ('aiq:gemini-3.1-flash-lite:dfree', '2001-02-03T08:00:00Z', 249), ('aiq:gemini-3.1-flash-lite:d', '2001-02-03T08:00:00Z', 400)`);
    expect(await takeAiPoolRequest(db, model, "free", t)).toBe("ok");
    expect(await takeAiPoolRequest(db, model, "free", t)).toBe("day"); // 250 = half of 500
    expect(await takeAiPoolRequest(db, model, "standard", t)).toBe("ok");
    const usage = (await readAiPoolUsage(db, t)).find((u) => u.model === model)!;
    expect(usage).toMatchObject({ used: 402, freePlanUsed: 250, limit: 500, freePlanLimit: 250 });

    await releaseAiPoolRequest(db, model, "free", t);
    expect((await readAiPoolUsage(db, t)).find((u) => u.model === model)).toMatchObject({ used: 401, freePlanUsed: 249 });
  });

  it("stops at the daily quota and when Google says the day is spent", async () => {
    const model = "gemini-3.5-flash-lite";
    await db.execute(sql`INSERT INTO api_rate_counters (scope, window_start, calls) VALUES ('aiq:gemini-3.5-flash-lite:d', '2001-02-03T08:00:00Z', 499)`);
    expect(await takeAiPoolRequest(db, model, "pro", t)).toBe("ok");
    expect(await takeAiPoolRequest(db, model, "pro", t)).toBe("day");

    const gemma = "gemma-4-31b-it";
    expect(await takeAiPoolRequest(db, gemma, "pro", t)).toBe("ok");
    await markAiPoolSpent(db, gemma, "day", t);
    expect(await takeAiPoolRequest(db, gemma, "pro", t)).toBe("day");
    // The next Pacific day (from 08:00 UTC in winter) starts from zero.
    expect(await takeAiPoolRequest(db, gemma, "pro", new Date("2001-02-04T08:00:00Z"))).toBe("ok");
  });

  it("skips a model for the rest of the minute after a 429, then tries it again", async () => {
    const model = "gemma-4-26b-a4b-it";
    await markAiPoolSpent(db, model, "minute", t);
    expect(await takeAiPoolRequest(db, model, "free", new Date(t.getTime() + 20_000))).toBe("busy");
    expect(await takeAiPoolRequest(db, model, "free", new Date(t.getTime() + 60_000))).toBe("ok");
  });

  it("refuses a model that is not in the pool", async () => {
    expect(await takeAiPoolRequest(db, "gemini-2.5-flash", "pro", t)).toBe("day");
  });
});
