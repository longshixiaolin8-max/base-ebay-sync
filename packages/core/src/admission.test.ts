import { describe, expect, it } from "vitest";
import {
  capacityAdmission,
  capacityHeadroom,
  JOB_RECORD_DAYS,
  newcomerLoad,
  tenantDbBytesPerDay,
  tenantDbGrowthBytes,
  tenantWorkerRequestsPerDay,
} from "./admission.js";
import { stableSlot } from "./stable-slot.js";

const MB = 1_000_000;
const free = (n: number) => Array.from({ length: n }, () => ({ plan: "free", products: 20, perItemListings: 20 }));
const base = { dbBytesUsed: 12 * MB, dbBytesLimit: 500 * MB };

describe("admission from remaining capacity", () => {
  it("models a tenant's Worker requests a day from its plan cadence and catalog", () => {
    expect(tenantWorkerRequestsPerDay(newcomerLoad("free"))).toBeCloseTo(45.9, 0);
    expect(tenantWorkerRequestsPerDay(newcomerLoad("standard"))).toBeCloseTo(261.5, 0);
  });

  it("admits Standard trials while the projection stays within 70%, and counts the slots left", () => {
    const d = capacityAdmission({ ...base, tenants: [] }, "standard");
    expect(d.admitted).toBe(true);
    // DB decides: (350 - 12) MB / (1,500 x 6.3 KB + 90 days of history, finished jobs
    // capped at 31 days) = 338 / 12.2 = ~27 (21 while finished jobs were kept forever).
    expect(d.slots).toBe(27);
  });

  it("grows kept history all along but finished-job records only up to 31 days' worth", () => {
    for (const plan of ["free", "standard", "pro"]) {
      const perDay = tenantDbBytesPerDay({ plan });
      expect(tenantDbGrowthBytes({ plan }, 10)).toBeCloseTo(perDay * 10, 6); // within retention: everything
      const at31 = tenantDbGrowthBytes({ plan }, JOB_RECORD_DAYS);
      const at365 = tenantDbGrowthBytes({ plan }, 365);
      expect(at365).toBeLessThan(perDay * 365);
      expect(at365 - at31).toBeGreaterThan(0); // orders and other kept history still grow
    }
    // Free: 1.67 MB a year before; about 0.47 MB with 31 days of job records.
    expect(tenantDbGrowthBytes({ plan: "free" }, 365) / 1e6).toBeCloseTo(0.47, 1);
  });

  it("uses each current tenant's actual load, not a head count", () => {
    const small = capacityAdmission({ ...base, tenants: free(50) }, "standard").slots;
    const heavy = capacityAdmission(
      // 50 full Standard catalogs already hold 50 x 1,500 x 6.3 KB = 472 MB.
      { ...base, dbBytesUsed: 12 * MB + 472 * MB, tenants: Array.from({ length: 50 }, () => ({ plan: "standard", products: 1500, perItemListings: 1500 })) },
      "standard",
    );
    expect(small).toBeGreaterThan(15);
    expect(heavy).toEqual({ admitted: false, limitedBy: "dbBytes", slots: 0 });
  });

  it("refuses when the fixed load leaves no Worker room, naming the resource", () => {
    const d = capacityAdmission({ ...base, tenants: [], fixedRequestsPerDay: 69_990 }, "free");
    expect(d).toEqual({ admitted: false, limitedBy: "workerRequests", slots: 0 });
  });

  it("50 Free + 1 Standard stays within the free tiers", () => {
    const tenants = [...free(50), { plan: "standard", products: 1500, perItemListings: 1500 }];
    const room = capacityHeadroom({ ...base, dbBytesUsed: 12 * MB + 50 * 20 * 6300 + 1500 * 6300, tenants });
    expect(room.workerRequests.projected).toBeLessThan(room.workerRequests.allowed);
    expect(room.dbBytes.projected).toBeLessThan(room.dbBytes.allowed);
  });
});

describe("stableSlot", () => {
  it("spreads keys evenly", () => {
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) counts[stableSlot(`listing-${i}`, 4)]! += 1;
    for (const c of counts) expect(c).toBeGreaterThan(850);
  });
});
