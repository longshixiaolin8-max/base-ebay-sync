import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { claimCatchUpRuns, recordScheduledRun } from "./scheduled-runs.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("catch-up claims (real Postgres)", () => {
  let db: Database;
  const stamp = Date.now();
  const never = `/test/never-${stamp}`;
  const fresh = `/test/fresh-${stamp}`;
  const stale = `/test/stale-${stamp}`;
  const routes = [never, fresh, stale];
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  afterAll(async () => {
    for (const r of routes) {
      await db.execute(sql`DELETE FROM scheduled_runs WHERE route = ${r}`);
      await db.execute(sql`DELETE FROM job_cursors WHERE job = ${"catch-up:" + r}`);
    }
    await db.$client.end();
  });

  it("claims routes that never succeeded or whose success is too old, once per retry window", async () => {
    await recordScheduledRun(db, { route: fresh, ok: true, durationMs: 5 });
    await recordScheduledRun(db, { route: stale, ok: true, durationMs: 5 });
    await db.execute(
      sql`UPDATE scheduled_runs SET last_ok_at = now() - interval '26 hours' WHERE route = ${stale}`,
    );
    const candidates = routes.map((route) => ({ route, staleAfterMinutes: 1500 }));

    expect(await claimCatchUpRuns(db, candidates, 60)).toEqual([never, stale].sort());
    // Claimed a moment ago: not again within the retry window, even from a racing tick.
    expect(await claimCatchUpRuns(db, candidates, 60)).toEqual([]);

    // The retry window has passed and the stale route still has no new success.
    await db.execute(
      sql`UPDATE job_cursors SET updated_at = now() - interval '61 minutes' WHERE job = ${"catch-up:" + stale}`,
    );
    expect(await claimCatchUpRuns(db, candidates, 60)).toEqual([stale]);

    // Once it succeeds it is no longer behind.
    await db.execute(
      sql`UPDATE job_cursors SET updated_at = now() - interval '61 minutes' WHERE job = ${"catch-up:" + stale}`,
    );
    await db.execute(sql`UPDATE scheduled_runs SET last_ok_at = now() WHERE route = ${stale}`);
    expect(await claimCatchUpRuns(db, candidates, 60)).toEqual([]);
    expect(await claimCatchUpRuns(db, [], 60)).toEqual([]);
  });
});
