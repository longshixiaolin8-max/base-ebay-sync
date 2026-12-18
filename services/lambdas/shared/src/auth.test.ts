import { beforeEach, describe, expect, it, vi } from "vitest";

const getClaims = vi.fn();
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getClaims } }) }));

const { verifyBearerToken } = await import("./auth.js");

describe("verifyBearerToken", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    getClaims.mockReset();
  });

  it("returns the user, email and tenant from verified claims", async () => {
    getClaims.mockResolvedValue({
      data: { claims: { sub: "u1", role: "authenticated", email: "a@example.com", app_metadata: { tenant_id: "t1" } } },
      error: null,
    });
    await expect(verifyBearerToken("Bearer tok")).resolves.toEqual({ userId: "u1", email: "a@example.com", tenantId: "t1" });
    expect(getClaims).toHaveBeenCalledWith("tok");
  });

  it("rejects a missing or malformed header without verifying anything", async () => {
    await expect(verifyBearerToken(undefined)).rejects.toThrow(/Missing or malformed/);
    await expect(verifyBearerToken("Basic abc")).rejects.toThrow(/Missing or malformed/);
    expect(getClaims).not.toHaveBeenCalled();
  });

  it("rejects a bad signature or an expired token", async () => {
    getClaims.mockResolvedValue({ data: null, error: { message: "Invalid JWT signature" } });
    await expect(verifyBearerToken("Bearer forged")).rejects.toThrow(/Invalid or expired access token: Invalid JWT signature/);
  });

  it("rejects tokens that verify but are not a signed-in user's (anon / service role / no subject)", async () => {
    for (const claims of [{ sub: "x", role: "anon" }, { sub: "x", role: "service_role" }, { role: "authenticated" }, { sub: "", role: "authenticated" }]) {
      getClaims.mockResolvedValueOnce({ data: { claims }, error: null });
      await expect(verifyBearerToken("Bearer t")).rejects.toThrow(/not a user session/);
    }
  });

  it("gives no tenant when app_metadata has none (the caller fails closed on that)", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", role: "authenticated", user_metadata: { tenant_id: "spoofed" } } }, error: null });
    await expect(verifyBearerToken("Bearer t")).resolves.toEqual({ userId: "u1", email: "", tenantId: undefined });
  });
});
