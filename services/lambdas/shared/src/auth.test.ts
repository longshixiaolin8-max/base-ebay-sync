import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getUser } }) }));

import { CallerRefusedError, verifyBearerToken } from "./auth.js";

const token = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const user = (factors?: { status: string }[]) => ({ id: "u1", email: "seller@example.com", app_metadata: { tenant_id: "t1" }, factors });
const refusal = (header?: string) => verifyBearerToken(header).then(() => "accepted", (err: unknown) => (err instanceof CallerRefusedError ? err.refusal : String(err)));

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://localhost");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sample");
});
afterEach(() => vi.unstubAllEnvs());

describe("verifyBearerToken", () => {
  it("accepts a sign-in that gave the code too", async () => {
    getUser.mockResolvedValue({ data: { user: user([{ status: "verified" }]) }, error: null });
    await expect(verifyBearerToken(`Bearer ${token({ aal: "aal2" })}`)).resolves.toEqual({ userId: "u1", email: "seller@example.com", tenantId: "t1" });
  });

  it("refuses a password alone when the account has a code", async () => {
    getUser.mockResolvedValue({ data: { user: user([{ status: "unverified" }, { status: "verified" }]) }, error: null });
    for (const claims of [{ aal: "aal1" }, {}, { aal: ["aal2"] }, { amr: "aal2" }, null, "aal2"]) expect(await refusal(`Bearer ${token(claims)}`)).toBe("sign_in");
    for (const broken of ["aal2", "a.%%%.c", ""]) expect(await refusal(`Bearer ${broken}`)).toBe("sign_in");
  });

  it("does not ask for a code nobody set up yet", async () => {
    for (const factors of [undefined, [], [{ status: "unverified" }]]) {
      getUser.mockResolvedValue({ data: { user: user(factors) }, error: null });
      expect(await refusal(`Bearer ${token({ aal: "aal1" })}`)).toBe("accepted");
    }
  });

  it("tells a sign-in that ended from Supabase not answering", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthApiError", message: "token is expired" } });
    expect(await refusal(`Bearer ${token({ aal: "aal2" })}`)).toBe("sign_in");
    getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthRetryableFetchError", message: "HTTP 503" } });
    expect(await refusal(`Bearer ${token({ aal: "aal2" })}`)).toBe("unavailable");
    getUser.mockClear();
    expect(await refusal(undefined)).toBe("sign_in");
    expect(await refusal("Basic abc")).toBe("sign_in");
    expect(getUser).not.toHaveBeenCalled();
  });
});
