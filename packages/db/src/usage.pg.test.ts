import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import {
  getAiUsage,
  getMonthlyPhotoUploadCount,
  nextAiAdmissionTime,
  releaseAiProcessing,
  releasePhotoUploads,
  settleAiProcessing,
  startOfJstDay,
  tryReserveAiProcessing,
  tryReservePhotoUploads,
} from "./usage.js";

describe("startOfJstDay / nextAiAdmissionTime", () => {
  it("cuts the day at midnight Japan time (15:00 UTC)", () => {
    expect(startOfJstDay(new Date("2026-12-08T14:59:59Z")).toISOString()).toBe("2026-12-07T15:00:00.000Z");
    expect(startOfJstDay(new Date("2026-12-08T15:00:00Z")).toISOString()).toBe("2026-12-08T15:00:00.000Z");
  });

  it("retries a daily refusal at the next JST midnight and a monthly one at the next month", () => {
    const now = new Date("2026-12-08T10:00:00Z");
    expect(nextAiAdmissionTime("daily_limit", now).toISOString()).toBe("2026-12-08T15:00:00.000Z");
    expect(nextAiAdmissionTime("monthly_limit", now).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(nextAiAdmissionTime("cost_budget", now).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

/**
 * Real-Postgres tests (same convention as jobs.test.ts: skipped without DATABASE_URL, always
 * run in CI). The point is the concurrency claim -- that parallel reservations against one
 * tenant never overshoot any of the three limits and a refusal leaves nothing behind --
 * which a mocked query builder cannot demonstrate.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("AI processing admission (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  const now = new Date("2026-12-08T03:00:00Z");

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });

  beforeEach(async () => {
    const [row] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('ai-admission-test') RETURNING id`);
    tenantId = row!.id;
  });

  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM usage_counters WHERE tenant_id IN (SELECT id FROM tenants WHERE name = 'ai-admission-test')`);
    await db.execute(sql`DELETE FROM tenants WHERE name = 'ai-admission-test'`);
  });

  const limits = { monthlyLimit: 2000, dailyLimit: 100, budgetMilliJpy: 700_000, reserveMilliJpy: 2_000 };

  it("photos: requests at the same moment never go past the month's number, and a request is counted whole or not at all", async () => {
    const answers = await Promise.all(Array.from({ length: 30 }, () => tryReservePhotoUploads(db, tenantId, 7, 100, now)));
    expect(answers.filter(Boolean)).toHaveLength(14);
    expect(await getMonthlyPhotoUploadCount(db, tenantId, now)).toBe(98);
    expect(await tryReservePhotoUploads(db, tenantId, 3, 100, now)).toBe(false);
    expect(await tryReservePhotoUploads(db, tenantId, 2, 100, now)).toBe(true);
    await releasePhotoUploads(db, tenantId, 2, now);
    expect(await getMonthlyPhotoUploadCount(db, tenantId, now)).toBe(98);
    // More than a whole month in one request is refused on the month's first request too.
    expect(await tryReservePhotoUploads(db, tenantId, 101, 100, new Date("2027-02-08T03:00:00Z"))).toBe(false);
  });

  it("photos: the month starts at midnight in Japan", async () => {
    expect(await tryReservePhotoUploads(db, tenantId, 5, 5, new Date("2026-12-31T14:59:59Z"))).toBe(true);
    expect(await tryReservePhotoUploads(db, tenantId, 5, 5, new Date("2026-12-31T14:59:59Z"))).toBe(false);
    expect(await tryReservePhotoUploads(db, tenantId, 5, 5, new Date("2026-12-31T15:00:00Z"))).toBe(true);
  });

  it("reserves count, day count and worst-case cost together, then settles to the measured cost", async () => {
    const r = await tryReserveAiProcessing(db, tenantId, limits, now);
    expect(r.ok).toBe(true);
    expect(await getAiUsage(db, tenantId, now)).toEqual({ monthCount: 1, dayCount: 1, monthCostMilliJpy: 2_000 });

    if (!r.ok) throw new Error("unreachable");
    await settleAiProcessing(db, r.reservation, 343);
    expect(await getAiUsage(db, tenantId, now)).toEqual({ monthCount: 1, dayCount: 1, monthCostMilliJpy: 343 });
  });

  it("releases everything when the processing fails", async () => {
    const r = await tryReserveAiProcessing(db, tenantId, limits, now);
    if (!r.ok) throw new Error("expected a reservation");
    await releaseAiProcessing(db, r.reservation);
    expect(await getAiUsage(db, tenantId, now)).toEqual({ monthCount: 0, dayCount: 0, monthCostMilliJpy: 0 });
  });

  it("never overshoots the daily limit under 300 concurrent reservations", async () => {
    const results = await Promise.all(Array.from({ length: 300 }, () => tryReserveAiProcessing(db, tenantId, limits, now)));
    expect(results.filter((r) => r.ok)).toHaveLength(100);
    expect(new Set(results.filter((r) => !r.ok).map((r) => (r.ok ? "" : r.reason)))).toEqual(new Set(["daily_limit"]));
    // The refused 200 rolled back their monthly +1 as well: no partial reservations.
    expect(await getAiUsage(db, tenantId, now)).toEqual({ monthCount: 100, dayCount: 100, monthCostMilliJpy: 200_000 });
  });

  it("never overshoots the cost budget under concurrency, and rolls back the counts it refused", async () => {
    const tight = { ...limits, budgetMilliJpy: 10_000 }; // room for exactly 5 worst-case calls
    const results = await Promise.all(Array.from({ length: 40 }, () => tryReserveAiProcessing(db, tenantId, tight, now)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect(await getAiUsage(db, tenantId, now)).toEqual({ monthCount: 5, dayCount: 5, monthCostMilliJpy: 10_000 });
  });

  it("refuses at the monthly limit even when the day has room", async () => {
    const small = { ...limits, monthlyLimit: 3 };
    for (let i = 0; i < 3; i++) expect((await tryReserveAiProcessing(db, tenantId, small, now)).ok).toBe(true);
    expect(await tryReserveAiProcessing(db, tenantId, small, now)).toEqual({ ok: false, reason: "monthly_limit" });
  });

  it("Free plan: a paid call is refused outright (budget 0), a free-tier call is allowed", async () => {
    const free = { monthlyLimit: 20, dailyLimit: 5, budgetMilliJpy: 0 };
    expect(await tryReserveAiProcessing(db, tenantId, { ...free, reserveMilliJpy: 2_000 }, now)).toEqual({ ok: false, reason: "cost_budget" });
    expect(await getAiUsage(db, tenantId, now)).toEqual({ monthCount: 0, dayCount: 0, monthCostMilliJpy: 0 });
    expect((await tryReserveAiProcessing(db, tenantId, { ...free, reserveMilliJpy: 0 }, now)).ok).toBe(true);
  });

  it("starts a fresh day at JST midnight while the month keeps counting", async () => {
    const tiny = { ...limits, dailyLimit: 1 };
    expect((await tryReserveAiProcessing(db, tenantId, tiny, new Date("2026-12-08T14:00:00Z"))).ok).toBe(true);
    expect((await tryReserveAiProcessing(db, tenantId, tiny, new Date("2026-12-08T14:30:00Z"))).ok).toBe(false);
    expect((await tryReserveAiProcessing(db, tenantId, tiny, new Date("2026-12-08T15:00:00Z"))).ok).toBe(true);
    expect((await getAiUsage(db, tenantId, new Date("2026-12-08T15:00:00Z"))).monthCount).toBe(2);
  });
});
