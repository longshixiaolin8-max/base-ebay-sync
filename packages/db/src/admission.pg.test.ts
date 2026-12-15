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
    const loads = await listTenantLoads(db);
    for (const l of loads) {
      expect(l.products).toBeGreaterThanOrEqual(0);
      expect(l.perItemListings).toBeGreaterThanOrEqual(0);
    }
    const report = await measureCapacityAdmission(db, "standard");
    expect(report.tenants).toBe(loads.length);
    expect(report.headroom.dbBytes.projected).toBeGreaterThan(0);
    expect(report.admitted).toBe(report.slots >= 1);
  });
});
