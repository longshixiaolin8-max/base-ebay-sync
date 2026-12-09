import { describe, expect, it } from "vitest";
import { planFairClaim, type FairClaimCandidate } from "./jobs.js";

/** n candidates for a tenant, oldest first, `ageSeconds` old and 1s apart. */
function jobsOf(tenantKey: string, n: number, ageSeconds = 1000): FairClaimCandidate[] {
  const now = Date.UTC(2026, 11, 9);
  return Array.from({ length: n }, (_, i) => ({
    id: `${tenantKey}-${String(i).padStart(3, "0")}`,
    tenantKey,
    availableAt: new Date(now - (ageSeconds - i) * 1000),
  }));
}

const fresh = { passes: new Map<string, number>(), clock: 0 };
const equalWeights = () => 1;

function tenantsOf(ids: string[]): string[] {
  return ids.map((id) => id.split("-")[0]!);
}

describe("planFairClaim", () => {
  it("splits a claim evenly between equal tenants, whatever their backlog age", () => {
    const plan = planFairClaim([...jobsOf("a", 50, 3600), ...jobsOf("b", 3, 10)], 4, fresh, equalWeights);
    expect(tenantsOf(plan.ids).sort()).toEqual(["a", "a", "b", "b"]);
  });

  it("takes each tenant's own jobs oldest first", () => {
    const plan = planFairClaim(jobsOf("a", 5), 3, fresh, equalWeights);
    expect(plan.ids).toEqual(["a-000", "a-001", "a-002"]);
  });

  it("weights the split by schedulingWeight", () => {
    const weight = (k: string) => (k === "biz" ? 4 : 1);
    const plan = planFairClaim([...jobsOf("biz", 40), ...jobsOf("std", 40)], 10, fresh, weight);
    expect(tenantsOf(plan.ids).filter((t) => t === "biz")).toHaveLength(8);
    expect(tenantsOf(plan.ids).filter((t) => t === "std")).toHaveLength(2);
  });

  it("gives an idle tenant's unused share to the others", () => {
    const plan = planFairClaim([...jobsOf("a", 10), ...jobsOf("b", 1)], 5, fresh, equalWeights);
    expect(tenantsOf(plan.ids).filter((t) => t === "a")).toHaveLength(4);
  });

  it("alternates one-job claims by carrying the passes forward", () => {
    let state = { passes: new Map<string, number>(), clock: 0 };
    const taken = new Set<string>();
    const order: string[] = [];
    const all = [...jobsOf("a", 5, 3600), ...jobsOf("b", 5, 60)];
    for (let i = 0; i < 6; i++) {
      const plan = planFairClaim(all.filter((c) => !taken.has(c.id)), 1, state, equalWeights);
      plan.ids.forEach((id) => taken.add(id));
      order.push(...tenantsOf(plan.ids));
      state = { passes: new Map([...state.passes, ...plan.passes]), clock: plan.clock };
    }
    expect(order).toEqual(["a", "b", "a", "b", "a", "b"]);
  });

  it("starts a returning tenant at the clock, not at its old low pass", () => {
    const state = { passes: new Map([["busy", 40], ["quiet", 2]]), clock: 40 };
    const plan = planFairClaim([...jobsOf("busy", 20), ...jobsOf("quiet", 20)], 6, state, equalWeights);
    expect(tenantsOf(plan.ids).filter((t) => t === "quiet")).toHaveLength(3);
    expect(plan.passes.get("quiet")).toBe(43);
  });

  it("never moves the clock backwards, and leaves it alone when there is nothing to claim", () => {
    expect(planFairClaim([], 5, { passes: new Map(), clock: 7 }, equalWeights)).toEqual({ ids: [], passes: new Map(), clock: 7 });
    const plan = planFairClaim(jobsOf("new", 3), 2, { passes: new Map(), clock: 7 }, equalWeights);
    expect(plan.clock).toBe(9);
  });

  it("keeps the clock at the tenant furthest behind among those competing", () => {
    // Limit 1 with three tenants: only one is served; the clock stays at the others' level.
    const plan = planFairClaim([...jobsOf("a", 2), ...jobsOf("b", 2), ...jobsOf("c", 2)], 1, fresh, equalWeights);
    expect(plan.ids).toHaveLength(1);
    expect(plan.clock).toBe(0);
  });
});
