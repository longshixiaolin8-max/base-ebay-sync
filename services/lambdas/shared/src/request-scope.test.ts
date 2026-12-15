import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SUBREQUEST_LIMIT,
  SUBREQUEST_RESERVE,
  hasSubrequestBudget,
  noteSubrequest,
  runInRequestScope,
  subrequestBudget,
} from "./request-scope.js";

describe("subrequest budget", () => {
  afterEach(() => {
    delete process.env.SUBREQUEST_LIMIT;
  });

  it("is unlimited outside a request scope (Node, tests)", () => {
    expect(subrequestBudget()).toEqual({ used: 0, remaining: Infinity });
    expect(hasSubrequestBudget(10_000)).toBe(true);
  });

  it("counts fetches made inside a scope against the Workers Free limit minus the reserve", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    try {
      await runInRequestScope(async () => {
        // The scope patches the global fetch on first use; the spy sits underneath it.
        await fetch("https://example.invalid/a");
        await fetch("https://example.invalid/b");
        expect(subrequestBudget()).toEqual({ used: 2, remaining: DEFAULT_SUBREQUEST_LIMIT - SUBREQUEST_RESERVE - 2 });
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("keeps each request's count separate", async () => {
    await runInRequestScope(async () => {
      noteSubrequest();
      noteSubrequest();
      await runInRequestScope(async () => {
        expect(subrequestBudget().used).toBe(0);
      });
      expect(subrequestBudget().used).toBe(2);
    });
  });

  it("reports exhaustion, and honors SUBREQUEST_LIMIT for a paid plan", async () => {
    await runInRequestScope(async () => {
      for (let i = 0; i < DEFAULT_SUBREQUEST_LIMIT - SUBREQUEST_RESERVE; i++) noteSubrequest();
      expect(subrequestBudget().remaining).toBe(0);
      expect(hasSubrequestBudget(1)).toBe(false);
      process.env.SUBREQUEST_LIMIT = "1000";
      expect(hasSubrequestBudget(1)).toBe(true);
    });
  });
});
