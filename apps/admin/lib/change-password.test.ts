import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { OFFLINE_MESSAGE } from "./api-error-text";
import { changePassword } from "./change-password";
import { isStrongPassword } from "./password-rule";

const client = (auth: Record<string, unknown>) => ({ auth }) as unknown as SupabaseClient;
const setup = (refused: unknown = null, failed: unknown = null) => {
  const own = {
    getUser: vi.fn(async () => ({ data: { user: { email: "seller@example.com" } }, error: null })),
    signInWithPassword: vi.fn(),
    updateUser: vi.fn(async () => ({ error: failed })),
  };
  const check = { signInWithPassword: vi.fn(async () => ({ error: refused })), signOut: vi.fn(async () => ({ error: null })) };
  return { own, check, run: () => changePassword(client(own), "present", "next", client(check)) };
};

describe("changing the password", () => {
  it("tries the present one on a client of its own, so the seller's sign-in stays", async () => {
    const { own, check, run } = setup();
    await run();
    expect(check.signInWithPassword).toHaveBeenCalledWith({ email: "seller@example.com", password: "present" });
    expect(check.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(own.signInWithPassword).not.toHaveBeenCalled();
    expect(own.updateUser).toHaveBeenCalledWith({ password: "next" });
  });

  it("changes nothing when the present one is wrong", async () => {
    for (const refused of [{ code: "invalid_credentials", status: 400 }, { status: 400 }]) {
      const { own, run } = setup(refused);
      await expect(run()).rejects.toThrow("現在のパスワードが正しくありません。");
      expect(own.updateUser).not.toHaveBeenCalled();
    }
  });

  it("does not call a lost connection or too many tries a wrong password", async () => {
    const lost = setup(Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", status: 0 }));
    await expect(lost.run()).rejects.toThrow(OFFLINE_MESSAGE);
    await expect(setup({ code: "over_request_rate_limit" }).run()).rejects.toThrow("リクエストが多すぎます。");
    expect(lost.own.updateUser).not.toHaveBeenCalled();
  });

  it("says what was wrong with the new one", async () => {
    await expect(setup(null, { code: "same_password" }).run()).rejects.toThrow("現在のパスワードと同じです。");
    await expect(setup(null, { code: "insufficient_aal" }).run()).rejects.toThrow("ログアウト");
  });

  it("asks for as strong a password as signing up does", () => {
    expect(isStrongPassword("Abcdefgh123!")).toBe(true);
    for (const weak of ["Abcdefg123!", "abcdefgh123!", "ABCDEFGH123!", "Abcdefghijk!", "Abcdefgh1234", `Aa1!${"x".repeat(125)}`]) expect(isStrongPassword(weak)).toBe(false);
  });
});
