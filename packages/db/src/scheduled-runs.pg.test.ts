import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { listScheduledRuns, recordScheduledRun, recordScheduledRunsOk } from "./scheduled-runs.js";
import { scheduledRuns } from "./schema.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("scheduled runs (real Postgres)", () => {
  let db: Database;
  const route = `/api/cron/test-${Date.now()}`;
  const row = async () => (await db.select().from(scheduledRuns).where(eq(scheduledRuns.route, route)))[0]!;

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  afterAll(async () => {
    await db.delete(scheduledRuns).where(eq(scheduledRuns.route, route));
    await db.$client.end();
  });

  it("records a success, skips a repeat within 5 minutes, and refreshes an older one", async () => {
    await recordScheduledRun(db, { route, ok: true, durationMs: 120 });
    const first = await row();
    expect(first.lastOkAt).not.toBeNull();
    expect(first.lastDurationMs).toBe(120);

    await recordScheduledRun(db, { route, ok: true, durationMs: 999 });
    expect((await row()).lastDurationMs).toBe(120);

    await db.execute(sql`UPDATE scheduled_runs SET last_ok_at = now() - interval '6 minutes' WHERE route = ${route}`);
    await recordScheduledRun(db, { route, ok: true, durationMs: 80 });
    expect((await row()).lastDurationMs).toBe(80);
  });

  it("counts every consecutive failure, keeps the last success, and resets on the next success", async () => {
    await recordScheduledRun(db, { route, ok: false, durationMs: 5, error: "x".repeat(900) });
    await recordScheduledRun(db, { route, ok: false, durationMs: 6, error: "DB connection refused" });
    const failing = await row();
    expect(failing.consecutiveFailures).toBe(2);
    expect(failing.lastError).toBe("DB connection refused");
    expect(failing.lastOkAt).not.toBeNull();

    await recordScheduledRun(db, { route, ok: true, durationMs: 50 });
    const recovered = await row();
    expect(recovered.consecutiveFailures).toBe(0);
    expect(recovered.lastError).toBe("DB connection refused");
    expect((await listScheduledRuns(db)).some((r) => r.route === route)).toBe(true);
  });

  it("records a success for several routes in one statement, with the same 5-minute rule", async () => {
    const a = `${route}-batch-a`;
    const b = `${route}-batch-b`;
    try {
      await recordScheduledRun(db, { route: a, ok: false, durationMs: 1, error: "down" });
      await recordScheduledRunsOk(db, [a, b, b], 40);
      const rows = await db.select().from(scheduledRuns).where(sql`${scheduledRuns.route} IN (${a}, ${b})`);
      expect(rows).toHaveLength(2);
      for (const r of rows) {
        expect(r.consecutiveFailures).toBe(0);
        expect(r.lastOkAt).not.toBeNull();
        expect(r.lastDurationMs).toBe(40);
      }

      await recordScheduledRunsOk(db, [a, b], 99); // within 5 minutes: no write
      const again = await db.select().from(scheduledRuns).where(sql`${scheduledRuns.route} IN (${a}, ${b})`);
      expect(again.map((r) => r.lastDurationMs)).toEqual([40, 40]);
      await recordScheduledRunsOk(db, [], 1); // nothing to record
    } finally {
      await db.delete(scheduledRuns).where(sql`${scheduledRuns.route} IN (${a}, ${b})`);
    }
  });

  it("truncates a long error message", async () => {
    const other = `${route}-long`;
    await recordScheduledRun(db, { route: other, ok: false, durationMs: 1, error: "y".repeat(900) });
    const [r] = await db.select().from(scheduledRuns).where(eq(scheduledRuns.route, other));
    expect(r!.lastError).toHaveLength(500);
    await db.delete(scheduledRuns).where(eq(scheduledRuns.route, other));
  });
});
