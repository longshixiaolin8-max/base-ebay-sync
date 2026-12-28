import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbClient, type Database, getMonthlyPhotoUploadCount, tenants, tryReservePhotoUploads } from "@ai-ec/db";
import { newListingPhotoSlots, startNewListing } from "./new-listing.js";
import { photoQuotaMessage } from "./photo-quota.js";

describe("photoQuotaMessage", () => {
  it("says how many are left, or that the month is used up", () => {
    expect(photoQuotaMessage(3000, 2995, 8)).toBe(
      "ご利用のプランでは、このサービスから送れる写真は月3,000枚までです。今月はあと5枚です(8枚選ばれています)。来月1日になると、また送れます。",
    );
    expect(photoQuotaMessage(3000, 3000, 1)).toContain("今月の分は使い切りました。");
    // Moved to a smaller plan in the middle of the month: never "あと-600枚".
    expect(photoQuotaMessage(400, 1000, 1)).toContain("今月の分は使い切りました。");
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("monthly photo allowance (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let made: string[];
  const storage = {
    createUploadSlots: async (paths: string[]) => {
      made.push(...paths);
      return paths.map((path) => ({ path, token: "t", signedUrl: "u" }));
    },
  } as never;
  const wipe = () =>
    db.execute(sql`DO $$ BEGIN
      DELETE FROM usage_counters WHERE tenant_id IN (SELECT id FROM tenants WHERE name = 'photo-quota-test');
      DELETE FROM new_listings WHERE tenant_id IN (SELECT id FROM tenants WHERE name = 'photo-quota-test');
      DELETE FROM tenants WHERE name = 'photo-quota-test'; END $$`);

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    made = [];
    const [t] = await db.insert(tenants).values({ name: "photo-quota-test", plan: "standard" }).returning({ id: tenants.id });
    tenantId = t!.id;
  });
  afterAll(async () => {
    if (db) await wipe();
  });

  it("stops at the plan's number, with nothing made and nothing counted for the refused request", async () => {
    const listing = await startNewListing({ db, tenantId });
    await tryReservePhotoUploads(db, tenantId, 2990, 3000);
    await expect(newListingPhotoSlots({ db, tenantId, storage }, listing.id, 11)).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("あと10枚") });
    expect(made).toHaveLength(0);
    await newListingPhotoSlots({ db, tenantId, storage }, listing.id, 10);
    expect(made).toHaveLength(10);
    await expect(newListingPhotoSlots({ db, tenantId, storage }, listing.id, 1)).rejects.toMatchObject({ code: "invalid" });
    expect(await getMonthlyPhotoUploadCount(db, tenantId)).toBe(3000);
  });

  it("gives the photos back when the storage could not prepare them", async () => {
    const listing = await startNewListing({ db, tenantId });
    const down = { createUploadSlots: async () => Promise.reject(new Error("storage down")) } as never;
    await expect(newListingPhotoSlots({ db, tenantId, storage: down }, listing.id, 4)).rejects.toThrow("storage down");
    expect(await getMonthlyPhotoUploadCount(db, tenantId)).toBe(0);
  });

  it("follows the plan the shop is on now", async () => {
    const listing = await startNewListing({ db, tenantId });
    await tryReservePhotoUploads(db, tenantId, 3000, 3000);
    await db.update(tenants).set({ plan: "pro" }).where(eq(tenants.id, tenantId));
    await expect(newListingPhotoSlots({ db, tenantId, storage }, listing.id, 1)).resolves.toHaveLength(1);
  });
});
