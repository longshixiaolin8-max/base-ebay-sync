import { describe, expect, it } from "vitest";
import { DEFAULT_COST_COEFFICIENTS, checksPerTenantPerDay, dailyImageBytes, dailyLoad, maxTenants, peakManagedProducts, utilization } from "./capacity-model.js";

const BRIEF_WORKLOAD = { newProductsPerDay: 50, changeEventsPerDay: 20, ordersPerDay: 10, imagesPerProduct: 5 };

describe("capacity model", () => {
  it("reproduces the brief's naive baseline: 358 jobs and 1,074 queue ops per tenant per day", () => {
    // The brief counts 288 checks + 50 registrations + 20 changes (no orders).
    const load = dailyLoad({ tenants: { standard: 1 }, workload: { ...BRIEF_WORKLOAD, ordersPerDay: 0 }, syncIntervalMinutes: 5, strategy: "naive" });
    expect(load.queuedJobs).toBe(358);
    expect(load.queueOperations).toBe(1074);
  });

  it("reproduces the brief's naive ceiling of 6 tenants within 70% of 10,000 queue ops", () => {
    const result = maxTenants({ workload: { ...BRIEF_WORKLOAD, ordersPerDay: 0 }, syncIntervalMinutes: 5, strategy: "naive" }, { standard: 1 });
    expect(result.maxTenants).toBe(6);
    expect(result.binding).toBe("queueOperations");
  });

  it("taking scheduled checks off the queue raises capacity, and the queue is still what binds", () => {
    const naive = maxTenants({ workload: BRIEF_WORKLOAD, syncIntervalMinutes: 5, strategy: "naive" }, { standard: 1 });
    const batched = maxTenants({ workload: BRIEF_WORKLOAD, syncIntervalMinutes: 5, strategy: "batched" }, { standard: 1 });
    expect(batched.maxTenants).toBeGreaterThan(naive.maxTenants * 4);
    expect(batched.binding).toBe("queueOperations");
  });

  it("adaptive polling checks idle tenants less often but never less than the base interval allows", () => {
    expect(checksPerTenantPerDay({ syncIntervalMinutes: 5, strategy: "naive" })).toBe(288);
    expect(checksPerTenantPerDay({ syncIntervalMinutes: 5, strategy: "adaptive" })).toBe(144 + 24);
    // An idle interval shorter than the base interval is clamped to the base interval.
    expect(checksPerTenantPerDay({ syncIntervalMinutes: 60, strategy: "adaptive" })).toBe(24);
  });

  it("meets the minimum target: 1 Standard + 1 Pro within the safety budget", () => {
    const load = dailyLoad({ tenants: { standard: 1, pro: 1 }, workload: BRIEF_WORKLOAD, syncIntervalMinutes: 5, strategy: "batched" });
    const report = utilization(load);
    expect(report.withinSafetyBudget).toBe(true);
    expect(peakManagedProducts({ standard: 1, pro: 1 })).toBe(1500);
  });

  it("reports storage as a time horizon and images separately", () => {
    const result = maxTenants({ workload: BRIEF_WORKLOAD, syncIntervalMinutes: 5, strategy: "batched" }, { standard: 1 });
    expect(result.yearsUntilStorageFull).toBeGreaterThan(0);
    // 2 tenants x 50 products x 5 images x 300KB = 150MB/day, as in the brief.
    expect(dailyImageBytes(2, BRIEF_WORKLOAD)).toBe(2 * 50 * 5 * 300 * 1024);
  });

  it("is monotonic: more tenants never use less of any resource", () => {
    const a = dailyLoad({ tenants: { standard: 3 }, workload: BRIEF_WORKLOAD, syncIntervalMinutes: 5, strategy: "adaptive" });
    const b = dailyLoad({ tenants: { standard: 4 }, workload: BRIEF_WORKLOAD, syncIntervalMinutes: 5, strategy: "adaptive" });
    for (const key of ["workerRequests", "queueOperations", "d1RowsRead", "d1RowsWritten"] as const) expect(b[key]).toBeGreaterThanOrEqual(a[key]);
    expect(DEFAULT_COST_COEFFICIENTS.queueOpsPerJob).toBe(3);
  });

  it("packing several work items per queue message is what lifts the queue ceiling (billing is per message)", () => {
    const base = { workload: BRIEF_WORKLOAD, syncIntervalMinutes: 5, strategy: "adaptive" as const };
    const one = maxTenants(base, { standard: 1 });
    const packed = maxTenants(base, { standard: 1 }, undefined, undefined, { ...DEFAULT_COST_COEFFICIENTS, workItemsPerMessage: 10 });
    expect(packed.maxTenants).toBeGreaterThan(one.maxTenants * 3);
    expect(packed.binding).not.toBe("queueOperations");
  });
});
