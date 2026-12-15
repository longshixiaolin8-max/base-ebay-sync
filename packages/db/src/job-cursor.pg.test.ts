import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { readJobCursor, saveJobCursor } from "./job-cursor.js";

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("job cursors (real Postgres)", () => {
  let db: Database;
  const job = `test-job-${Date.now()}`;
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  afterAll(async () => {
    await saveJobCursor(db, job, undefined);
    await db.$client.end();
  });

  it("saves, replaces and clears a job's cursor", async () => {
    expect(await readJobCursor(db, job)).toBeUndefined();
    await saveJobCursor(db, job, "tenant-a|0|100");
    await saveJobCursor(db, job, "tenant-b|0|0");
    expect(await readJobCursor(db, job)).toBe("tenant-b|0|0");
    await saveJobCursor(db, job, undefined);
    expect(await readJobCursor(db, job)).toBeUndefined();
  });
});
