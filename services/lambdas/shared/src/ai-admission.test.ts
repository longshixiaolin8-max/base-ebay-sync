import { describe, expect, it, vi } from "vitest";

const tryReserveAiProcessing = vi.fn();
const settleAiProcessing = vi.fn();
vi.mock("@ai-ec/db", () => ({
  tryReserveAiProcessing: (...a: unknown[]) => tryReserveAiProcessing(...a),
  settleAiProcessing: (...a: unknown[]) => settleAiProcessing(...a),
  releaseAiProcessing: vi.fn(),
}));

const { admitAiProcessing, aiBillingMode, configuredAiModel, settleAiCalls } = await import("./ai-admission.js");

describe("AI admission", () => {
  it("treats the provider as billed unless explicitly marked free", () => {
    expect(aiBillingMode({})).toBe("paid");
    expect(aiBillingMode({ AI_PROVIDER_BILLING: "free" })).toBe("free");
    expect(aiBillingMode({ AI_PROVIDER_BILLING: "FREE" })).toBe("paid");
  });

  it("mirrors createAIModelClient's default models", () => {
    expect(configuredAiModel({})).toBe("gemini-3.1-flash-lite");
    expect(configuredAiModel({ AI_PROVIDER: "openai" })).toBe("gpt-4o-mini");
    expect(configuredAiModel({ GEMINI_MODEL: "gemini-2.5-flash-lite" })).toBe("gemini-2.5-flash-lite");
  });

  it("reserves with the plan's registry limits and the model's worst-case cost", async () => {
    tryReserveAiProcessing.mockResolvedValueOnce({ ok: false, reason: "cost_budget" });
    const now = new Date("2026-12-08T00:00:00Z");
    await admitAiProcessing({} as never, "t1", "standard", {}, now);
    const [, tenant, limits, at] = tryReserveAiProcessing.mock.calls[0]!;
    expect(tenant).toBe("t1");
    expect(at).toBe(now);
    expect(limits).toMatchObject({ monthlyLimit: 2000, dailyLimit: 100, budgetMilliJpy: 700_000 });
    expect(limits.reserveMilliJpy).toBeGreaterThan(0);
  });

  it("reserves nothing for cost on a free provider, so the Free plan (budget 0) can still run", async () => {
    tryReserveAiProcessing.mockClear().mockResolvedValueOnce({ ok: true, reservation: {} });
    await admitAiProcessing({} as never, "t1", "free", { AI_PROVIDER_BILLING: "free" });
    expect(tryReserveAiProcessing.mock.calls[0]![2]).toEqual({ monthlyLimit: 20, dailyLimit: 5, budgetMilliJpy: 0, reserveMilliJpy: 0 });
  });

  it("settles to the measured cost of the calls made", async () => {
    const reservation = { tenantId: "t1", reservedAt: new Date(), reservedMilliJpy: 5000 };
    const cost = await settleAiCalls({} as never, reservation, [{ model: "gemini-2.5-flash-lite", usage: { inputTokens: 2500, outputTokens: 1200 } }], {});
    // (2500*0.10 + 1200*0.40) / 1e6 USD * 160 JPY/USD = 0.1168 JPY -> 117 milli-yen (rounded up)
    expect(cost).toBe(117);
    expect(settleAiProcessing).toHaveBeenCalledWith({}, reservation, 117);
  });
});
