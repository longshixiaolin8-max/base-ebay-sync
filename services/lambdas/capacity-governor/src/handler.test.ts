import { DEFAULT_SCALING_POLICY } from "@ai-ec/core";
import { getScalingHistory, getServiceState, setScalingPolicy } from "@ai-ec/db";
import { getDb } from "@ai-ec/lambda-shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type StripeMoney, alertOnFreeTenants, alertOnLowCapacity, alertOnWidenedEbayChecks, governCapacity } from "./handler.js";

/**
 * Mock test of the daily governor on a real Postgres (V14.1 模擬試験): fake Stripe, real
 * measurement, decision, snapshot, audit log and service state. Skipped without DATABASE_URL.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const NOW = new Date("2027-03-10T00:30:00Z"); // 09:30 JST

describe.skipIf(!DATABASE_URL)("capacity governor (real Postgres, fake Stripe)", () => {
  const db = DATABASE_URL ? getDb() : (undefined as never);
  const notify = vi.fn().mockResolvedValue(undefined);
  const stripeOk = (over: Partial<StripeMoney> = {}) =>
    vi.fn().mockResolvedValue({ availableJpy: 0, pendingJpy: 2_980, overduePayouts: 0, monthlyRecurringRevenueJpy: 2_980, chargedContracts: 1, ...over });

  const admissionWith = (slots: number) =>
    vi.fn().mockResolvedValue({
      admitted: slots >= 1,
      limitedBy: slots >= 1 ? null : "dbBytes",
      slots,
      tenants: 1,
      headroom: { workerRequests: { projected: 0, allowed: 70_000 }, dbBytes: { projected: 0, allowed: 350e6 } },
    });
  const roomy = admissionWith(20);

  beforeEach(async () => {
    notify.mockClear();
    await db.execute(sql`DELETE FROM scaling_snapshots`);
    await db.execute(sql`DELETE FROM platform_settings`);
    await db.execute(sql`DELETE FROM audit_log WHERE action = 'scaling_decision_changed'`);
  });
  afterAll(async () => {
    if (!DATABASE_URL) return;
    await db.execute(sql`DELETE FROM scaling_snapshots`);
    await db.execute(sql`DELETE FROM platform_settings`);
    await db.execute(sql`DELETE FROM audit_log WHERE action = 'scaling_decision_changed'`);
  });

  const auditCount = async () =>
    Number((await db.execute<{ n: string }>(sql`SELECT count(*)::text AS n FROM audit_log WHERE action = 'scaling_decision_changed'`))[0]!.n);

  it("a quiet free platform: records the day, stays normal, tells no one; a re-run is idempotent", async () => {
    const r1 = await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy }, NOW);
    expect(r1).toMatchObject({ takenOn: "2027-03-10", changed: true, stripe: "ok" });
    expect(r1.decision).toMatchObject({ serviceMode: "normal", signupsOpen: true, monthlyInfraCostJpy: 0 });
    expect(notify).not.toHaveBeenCalled();

    const r2 = await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy }, new Date(NOW.getTime() + 3_600_000));
    expect(r2.changed).toBe(false);
    expect(await getScalingHistory(db, 30)).toHaveLength(1);
    expect(await auditCount()).toBe(1);
    expect(await getServiceState(db, NOW)).toEqual({ serviceMode: "normal", signupsOpen: true, reason: null });
  });

  it("keeps the day's member counts with the decision, and says so when Stripe could not be read", async () => {
    await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy }, NOW);
    const [ok] = await getScalingHistory(db, 30);
    expect(ok!.decision.members).toMatchObject({ mrrJpy: 2_980, chargedContracts: 1, paying: expect.any(Number), trialing: expect.any(Number) });
    expect(ok!.decision.action).toBeDefined();

    await governCapacity(db, { readStripe: vi.fn().mockRejectedValue(new Error("down")), notify, measureAdmission: roomy }, NOW);
    const [failed] = await getScalingHistory(db, 30);
    expect(failed!.decision.members).toMatchObject({ mrrJpy: null, chargedContracts: null, paying: expect.any(Number) });
  });

  it("deletes finished jobs older than 30 days in the daily run (work records only)", async () => {
    const marker = `governor-prune-${Date.now()}`;
    await db.execute(sql`
      INSERT INTO jobs (type, payload, status, updated_at)
      VALUES ('ebay_sync', ${JSON.stringify({ marker })}::jsonb, 'completed', now() - interval '40 days')
    `);
    const r = await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy }, NOW);
    expect(typeof r.prunedJobs).toBe("number");
    const left = await db.execute(sql`SELECT 1 FROM jobs WHERE payload ->> 'marker' = ${marker}`);
    expect(left.length).toBe(0);
  });

  it("removes photos of new listings abandoned for a week, and settles each listing", async () => {
    // The cleanup reads every tenant's listings, so it runs at the real time here: at NOW (in
    // the future) other test files' fresh listings would look abandoned and be removed.
    const at = new Date();
    const [t] = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES ('governor-photos') RETURNING id`);
    const [l] = await db.execute<{ id: string }>(
      sql`INSERT INTO new_listings (tenant_id, updated_at) VALUES (${t!.id}, ${new Date(at.getTime() - 8 * 86_400_000).toISOString()}::timestamptz) RETURNING id`,
    );
    const removed: string[] = [];
    const photoStorage = {
      createUploadSlots: vi.fn(),
      signedReadUrls: vi.fn(),
      download: vi.fn(),
      remove: vi.fn(),
      removeFolder: vi.fn(async (prefix: string) => {
        removed.push(prefix);
      }),
    };
    const r = await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy, photoStorage }, at);
    expect(removed).toContain(`${t!.id}/${l!.id}/`);
    expect(r.cleanedListingPhotos).toBeGreaterThanOrEqual(1);
    expect(await db.execute(sql`SELECT 1 FROM new_listings WHERE id = ${l!.id}`)).toHaveLength(0);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${t!.id}`);
  });

  it("a funds shortfall puts the platform in protect mode, audits it once and notifies the operator", async () => {
    await setScalingPolicy(db, { ...DEFAULT_SCALING_POLICY, bankBalanceJpy: 1_000, bankBalanceConfirmedOn: "2027-03-09", unpaidBillsJpy: 20_000 }, "op");
    const r = await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy }, NOW);
    expect(r.decision.serviceMode).toBe("protect");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain("protect");
    expect(await getServiceState(db, NOW)).toMatchObject({ serviceMode: "protect", signupsOpen: false });
    expect(await auditCount()).toBe(1);
  });

  it("a Stripe outage doesn't stop the day's decision, and an overdue payout is flagged", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("stripe down"));
    expect((await governCapacity(db, { readStripe: failing, notify, measureAdmission: roomy }, NOW)).stripe).toBe("error");
    const late = await governCapacity(db, { readStripe: stripeOk({ overduePayouts: 1 }), notify, measureAdmission: roomy }, NOW);
    expect(late.decision.alerts.map((a) => a.kind)).toContain("payout_delay");
  });

  it("a Stripe read that never answers times out, and the day's decision is still recorded", async () => {
    const hanging = vi.fn(() => new Promise<never>(() => {}));
    const r = await governCapacity(db, { readStripe: hanging, notify, measureAdmission: roomy, stripeTimeoutMs: 50 }, NOW);
    expect(r.stripe).toBe("error");
    expect(r.takenOn).toBe("2027-03-10");
    expect(await getScalingHistory(db, 30)).toHaveLength(1);
  });

  it("the forecast uses the recorded history of earlier days", async () => {
    for (let d = 1; d <= 3; d++) await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy }, new Date(Date.UTC(2027, 2, d, 1)));
    const r = await governCapacity(db, { readStripe: stripeOk(), notify, measureAdmission: roomy }, new Date(Date.UTC(2027, 2, 4, 1)));
    expect(r.decision.resources.map((x) => x.resource).sort()).toEqual(["aiCost", "dbStorage", "jobsPerDay"]);
    expect(await getScalingHistory(db, 30)).toHaveLength(4);
  });

  it("tells the operator once a week that eBay orders are looked up less often, counting only shops connected to eBay", async () => {
    const name = "governor-ebay-pace";
    const made = await db.execute<{ id: string }>(sql`INSERT INTO tenants (name, plan) SELECT ${name}, 'standard' FROM generate_series(1, 61) RETURNING id`);
    const shops = made.map((t) => ({ id: t.id, plan: "standard" }));
    const list = async () => shops as never;
    const connect = (ids: string[], channel: string) =>
      db.execute(sql`INSERT INTO oauth_connections (tenant_id, channel, external_account_id, encrypted_token, expires_at) SELECT id, ${channel}, 'default', 'x', now() FROM tenants WHERE id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    const ids = shops.map((s) => s.id);
    const t0 = new Date();
    try {
      // 61 shops, 58 of them on eBay (the others only on BASE): every minute still fits.
      await connect(ids, "base");
      await connect(ids.slice(0, 58), "ebay");
      expect(await alertOnWidenedEbayChecks(db, notify, t0, list)).toBe(1);
      expect(notify).not.toHaveBeenCalled();
      await connect(ids.slice(58), "ebay");
      expect(await alertOnWidenedEbayChecks(db, notify, t0, list)).toBe(2);
      await alertOnWidenedEbayChecks(db, notify, new Date(t0.getTime() + 86_400_000), list);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0]![0]).toContain("2 分ごと");
      expect(notify.mock.calls[0]![1]).toContain("フリーは 10 分ごと");
    } finally {
      await db.execute(sql`DELETE FROM oauth_connections WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${name})`);
      await db.execute(sql`DELETE FROM tenants WHERE name = ${name}`);
      await db.execute(sql`DELETE FROM audit_log WHERE action = 'ebay_order_checks_widened'`);
    }
  });

  it("reports the tenant slots left, and tells the operator once a week when few Standard slots remain", async () => {
    await db.execute(sql`DELETE FROM audit_log WHERE action = 'capacity_slots_low'`);
    const t0 = new Date();
    expect(await alertOnLowCapacity(db, notify, t0, roomy)).toEqual({ standardSlots: 20, freeSlots: 20 });
    expect(notify).not.toHaveBeenCalled();

    const tight = admissionWith(2);
    expect(await alertOnLowCapacity(db, notify, t0, tight)).toEqual({ standardSlots: 2, freeSlots: 2 });
    await alertOnLowCapacity(db, notify, new Date(t0.getTime() + 86_400_000), tight);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain("スタンダード2社分");
    await db.execute(sql`DELETE FROM audit_log WHERE action = 'capacity_slots_low'`);
  });

  it("tells the operator once a week while Free tenants are at or above the threshold", async () => {
    // One snapshot for the whole test: the count covers every tenant in the database, and other
    // test files add and remove Free tenants meanwhile. Rolled back at the end.
    const rollback = new Error("rollback");
    const run = db.transaction(
      async (tx) => {
        const alert = (now: Date, threshold: number) => alertOnFreeTenants(tx as unknown as typeof db, notify, now, threshold);
        await tx.execute(sql`DELETE FROM audit_log WHERE action = 'free_tenants_over_threshold'`);
        const before = await alert(NOW, 1_000_000);
        expect(notify).not.toHaveBeenCalled();
        await tx.execute(
          sql`INSERT INTO tenants (name, plan, status) VALUES ('free-1', 'free', 'active'), ('free-2', 'free', 'trialing'), ('free-gone', 'free', 'canceled')`,
        );
        const threshold = before + 2;
        const t0 = new Date(); // audit rows carry the database's now()
        expect(await alert(t0, threshold)).toBe(before + 2); // the canceled one does not count
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0]![0]).toContain("フリープラン利用者");
        await alert(new Date(t0.getTime() + 6 * 86_400_000), threshold);
        expect(notify).toHaveBeenCalledTimes(1); // within the week: no repeat
        await alert(new Date(t0.getTime() + 8 * 86_400_000), threshold);
        expect(notify).toHaveBeenCalledTimes(2); // a week later: reminded again
        throw rollback;
      },
      { isolationLevel: "repeatable read" },
    );
    await expect(run).rejects.toBe(rollback);
  });
});
