import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listTenantLoads, measureCapacityAdmission } from "./admission.js";
import { createDbClient, type Database } from "./client.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("capacity admission (real Postgres)", () => {
  let db: Database;
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("measures every tenant's load and the database size in a few queries", async () => {
    // Other test files create and delete their own tenants in parallel, so the count is only
    // compared once it held still across the measurement.
    let loads = await listTenantLoads(db);
    let report = await measureCapacityAdmission(db, "standard");
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const after = await listTenantLoads(db);
      if (after.length === loads.length && report.tenants === loads.length) break;
      await new Promise((r) => setTimeout(r, 50));
      loads = await listTenantLoads(db);
      report = await measureCapacityAdmission(db, "standard");
    }
    for (const l of loads) {
      expect(l.products).toBeGreaterThanOrEqual(0);
      expect(l.perItemListings).toBeGreaterThanOrEqual(0);
    }
    expect(report.tenants).toBe(loads.length);
    expect(report.headroom.dbBytes.projected).toBeGreaterThan(0);
    expect(report.admitted).toBe(report.slots >= 1);
  });
});
