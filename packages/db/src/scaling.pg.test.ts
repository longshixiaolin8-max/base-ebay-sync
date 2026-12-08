import { DEFAULT_SCALING_POLICY, type ScalingDecision } from "@ai-ec/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import {
  getScalingHistory,
  getScalingPolicy,
  getServiceState,
  jstDay,
  measurePlatformUsage,
  recordScalingSnapshot,
  setScalingPolicy,
} from "./scaling.js";

const DATABASE_URL = process.env.DATABASE_URL;

function decision(over: Partial<ScalingDecision>): ScalingDecision {
  return {
    resources: [],
    action: { kind: "none" },
    serviceMode: "normal",
    protectReasons: [],
    signupsOpen: true,
    signupsClosedReason: null,
    alerts: [],
    monthlyInfraCostJpy: 0,
    monthlyMarginJpy: 0,
    ...over,
  };
}

describe.skipIf(!DATABASE_URL)("scaling storage (real Postgres)", () => {
  let db: Database;
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM scaling_snapshots`);
    await db.execute(sql`DELETE FROM platform_settings`);
  });
  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM scaling_snapshots`);
    await db.execute(sql`DELETE FROM platform_settings`);
  });

  it("policy defaults to stay-free and round-trips; an invalid one is refused", async () => {
    expect(await getScalingPolicy(db)).toEqual(DEFAULT_SCALING_POLICY);
    const policy = { ...DEFAULT_SCALING_POLICY, approvedMonthlyBudgetJpy: 5_000, bankBalanceJpy: 120_000, bankBalanceConfirmedOn: "2027-01-05" };
    await setScalingPolicy(db, policy, "operator@example.com");
    expect(await getScalingPolicy(db)).toEqual(policy);
    await expect(setScalingPolicy(db, { ...policy, approvedMonthlyBudgetJpy: -1 }, "x")).rejects.toThrow();
    await expect(setScalingPolicy(db, { ...policy, unknownField: 1 }, "x")).rejects.toThrow();
  });

  it("one row per day: a re-run replaces the day, and returns the previous day for change detection", async () => {
    expect(await recordScalingSnapshot(db, "2027-01-01", { a: 1 }, decision({}))).toBeNull();
    const prev = await recordScalingSnapshot(db, "2027-01-02", { a: 2 }, decision({ action: { kind: "prepare", resources: ["dbStorage"], detail: "" } }));
    expect(prev!.takenOn).toBe("2027-01-01");
    const again = await recordScalingSnapshot(db, "2027-01-02", { a: 3 }, decision({}));
    expect(again!.takenOn).toBe("2027-01-02"); // a same-day re-run compares with that day's earlier run
    expect(again!.decision.action.kind).toBe("prepare");
    const history = await getScalingHistory(db, 30);
    expect(history.map((h) => [h.takenOn, h.readings])).toEqual([
      ["2027-01-01", { a: 1 }],
      ["2027-01-02", { a: 3 }],
    ]);
  });

  it("service state follows the latest fresh decision, and ignores one older than 3 days", async () => {
    const now = new Date("2027-01-10T03:00:00Z"); // 12:00 JST
    expect(await getServiceState(db, now)).toEqual({ serviceMode: "normal", signupsOpen: true, reason: null });
    await recordScalingSnapshot(
      db,
      "2027-01-09",
      {},
      decision({ serviceMode: "protect", signupsOpen: false, protectReasons: ["資金不足"], signupsClosedReason: "資金不足" }),
    );
    expect(await getServiceState(db, now)).toEqual({ serviceMode: "protect", signupsOpen: false, reason: "資金不足" });
    expect((await getServiceState(db, new Date("2027-01-14T03:00:00Z"))).serviceMode).toBe("normal");
  });

  it("measures the database and the previous JST day's jobs", async () => {
    const usage = await measurePlatformUsage(db);
    expect(usage.dbBytes).toBeGreaterThan(1_000_000);
    expect(usage.jobsYesterday).toBeGreaterThanOrEqual(0);
    expect(jstDay(new Date("2027-01-09T15:30:00Z"))).toBe("2027-01-10");
  });
});
