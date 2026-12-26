import { describe, expect, it, vi } from "vitest";

const tryReserveAiProcessing = vi.fn();
const settleAiProcessing = vi.fn();
vi.mock("@ai-ec/db", () => ({
  tryReserveAiProcessing: (...a: unknown[]) => tryReserveAiProcessing(...a),
  settleAiProcessing: (...a: unknown[]) => settleAiProcessing(...a),
  releaseAiProcessing: vi.fn(),
}));

const { admitAiProcessing, admitAiTranslation, aiBillingMode, configuredAiModel, createPlatformAiClient, settleAiCalls } = await import("./ai-admission.js");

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

  it("reserves nothing for a paying plan while the pool is free and no paid key is set", async () => {
    tryReserveAiProcessing.mockClear().mockResolvedValue({ ok: true, reservation: {} });
    await admitAiProcessing({} as never, "t1", "pro", { AI_PROVIDER_BILLING: "free", GEMINI_API_KEY: "k" });
    expect(tryReserveAiProcessing.mock.calls[0]![2].reserveMilliJpy).toBe(0);
  });

  it("reserves the paid fallback's worst case for a paying plan once a paid key exists, never for Free", async () => {
    tryReserveAiProcessing.mockClear().mockResolvedValue({ ok: true, reservation: {} });
    const env = { AI_PROVIDER_BILLING: "free", GEMINI_API_KEY: "k", GEMINI_PAID_API_KEY: "p" };
    await admitAiProcessing({} as never, "t1", "standard", env);
    await admitAiProcessing({} as never, "t2", "free", env);
    await admitAiTranslation({} as never, "t3", "standard", env);
    // 3.1 Flash-Lite at 8,000 in / 8,192 out: (8000*0.25 + 8192*1.5)/1e6 * 160 = 2.286 JPY
    expect(tryReserveAiProcessing.mock.calls[0]![2].reserveMilliJpy).toBe(2287);
    expect(tryReserveAiProcessing.mock.calls[1]![2].reserveMilliJpy).toBe(0);
    expect(tryReserveAiProcessing.mock.calls[2]![2].reserveMilliJpy).toBeGreaterThan(0);
    expect(tryReserveAiProcessing.mock.calls[2]![2].reserveMilliJpy).toBeLessThan(2287);
  });

  it("charges each call by the account that served it: free-pool calls cost nothing", async () => {
    settleAiProcessing.mockClear();
    const reservation = { tenantId: "t1", reservedAt: new Date(), reservedMilliJpy: 2287 };
    const usage = { inputTokens: 2500, outputTokens: 1200 };
    expect(await settleAiCalls({} as never, reservation, [{ model: "gemini-3.1-flash-lite", usage, billing: "free" }], {})).toBe(0);
    // (2500*0.25 + 1200*1.5)/1e6 * 160 = 0.388 JPY
    expect(await settleAiCalls({} as never, reservation, [{ model: "gemini-3.1-flash-lite", usage, billing: "paid" }], { AI_PROVIDER_BILLING: "free" })).toBe(388);
  });

  it("needs a Gemini key, and gives the Free plan's client no paid key", async () => {
    expect(() => createPlatformAiClient({} as never, {}, "free", "photo")).toThrow(/GEMINI_API_KEY/);
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);
    const client = createPlatformAiClient({} as never, { GEMINI_API_KEY: "k", GEMINI_PAID_API_KEY: "p" }, "free", "photo");
    expect(client.generateJson).toBeTypeOf("function");
    // Help that must cost nothing refuses a provider that bills.
    expect(() => createPlatformAiClient({} as never, { GEMINI_API_KEY: "k" }, "standard", "photo", { freeOnly: true })).toThrow(/no free AI/);
    expect(() => createPlatformAiClient({} as never, { GEMINI_API_KEY: "k", AI_PROVIDER_BILLING: "free" }, "standard", "photo", { freeOnly: true })).not.toThrow();
    vi.unstubAllGlobals();
  });
});
