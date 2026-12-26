import { categoryConditionsCacheKey, createDbClient, readTaxonomyCache, writeTaxonomyCache, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkConditionForCategory } from "./ebay-condition-check.js";

const DATABASE_URL = process.env.DATABASE_URL;
const CATEGORY = "condition-check-test";
const row = (conditionId: string) => ({ conditionId, conditionDescription: "x", needsDetails: false });

describe.skipIf(!DATABASE_URL)("asking eBay which conditions a category takes (real Postgres)", () => {
  let db: Database;
  const clear = () => db.execute(sql`delete from ebay_taxonomy_cache where key = ${categoryConditionsCacheKey(CATEGORY)}`);
  const ebay = (answer: () => Promise<ReturnType<typeof row>[]>) => ({
    getApplicationAccessToken: vi.fn(async () => "app-token"),
    getConditionPolicies: vi.fn(answer),
  });

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(clear);
  afterAll(clear);

  it("asks once per category and keeps only what the check needs", async () => {
    const adapter = ebay(async () => [row("1000"), row("3000")]);
    expect(await checkConditionForCategory(db, adapter, CATEGORY, "NEW")).toEqual({ status: "ok", send: "NEW" });
    expect(await checkConditionForCategory(db, adapter, CATEGORY, "USED_GOOD")).toEqual({ status: "ok", send: "USED_EXCELLENT" });
    expect(adapter.getConditionPolicies).toHaveBeenCalledTimes(1);
    expect(adapter.getConditionPolicies).toHaveBeenCalledWith("app-token", CATEGORY);
    expect(await readTaxonomyCache(db, categoryConditionsCacheKey(CATEGORY))).toEqual([
      { conditionId: "1000", needsDetails: false },
      { conditionId: "3000", needsDetails: false },
    ]);
  });

  it("asks again before refusing on an older answer, and not on one from today", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await writeTaxonomyCache(db, categoryConditionsCacheKey(CATEGORY), [{ conditionId: "1000", needsDetails: false }], twoDaysAgo);
    const adapter = ebay(async () => [row("1000"), row("7000")]);
    expect(await checkConditionForCategory(db, adapter, CATEGORY, "FOR_PARTS_OR_NOT_WORKING")).toEqual({ status: "ok", send: "FOR_PARTS_OR_NOT_WORKING" });
    expect(await checkConditionForCategory(db, adapter, CATEGORY, "USED_GOOD")).toEqual({ status: "not_allowed", allowed: ["NEW", "FOR_PARTS_OR_NOT_WORKING"] });
    expect(adapter.getConditionPolicies).toHaveBeenCalledTimes(1);
  });

  it("blocks nothing when eBay cannot be asked or answers with nothing, and keeps no such answer", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const down = ebay(async () => {
      throw new Error("503");
    });
    expect(await checkConditionForCategory(db, down, CATEGORY, "USED_GOOD")).toEqual({ status: "ok", send: "USED_GOOD" });
    expect(await checkConditionForCategory(db, ebay(async () => []), CATEGORY, "USED_GOOD")).toEqual({ status: "ok", send: "USED_GOOD" });
    expect(await readTaxonomyCache(db, categoryConditionsCacheKey(CATEGORY))).toBeUndefined();
    warned.mockRestore();
  });
});
