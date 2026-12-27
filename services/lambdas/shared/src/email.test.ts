import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMock = vi.fn();

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: (payload: unknown) => sendMock(payload) };
  },
}));

const { isEmailReady, sendEmail } = await import("./email.js");

describe("sendEmail", () => {
  const originalFromEmail = process.env.EMAIL_FROM_ADDRESS;
  const originalApiKey = process.env.RESEND_API_KEY;

  beforeEach(() => {
    sendMock.mockReset().mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env.EMAIL_FROM_ADDRESS = "notifications@example.com";
    process.env.RESEND_API_KEY = "re_test_key";
  });

  afterEach(() => {
    if (originalFromEmail === undefined) delete process.env.EMAIL_FROM_ADDRESS;
    else process.env.EMAIL_FROM_ADDRESS = originalFromEmail;
    if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalApiKey;
  });

  it("is ready only with both settings", () => {
    expect(isEmailReady()).toBe(true);
    process.env.RESEND_API_KEY = "";
    expect(isEmailReady()).toBe(false);
    process.env.RESEND_API_KEY = "re_test_key";
    delete process.env.EMAIL_FROM_ADDRESS;
    expect(isEmailReady()).toBe(false);
  });

  it("throws a clear error when EMAIL_FROM_ADDRESS isn't configured, instead of silently no-op'ing", async () => {
    delete process.env.EMAIL_FROM_ADDRESS;
    await expect(sendEmail({ to: "seller@example.com", subject: "s", bodyText: "b" })).rejects.toThrow(/EMAIL_FROM_ADDRESS is not configured/);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("throws a clear error when RESEND_API_KEY isn't configured, instead of silently no-op'ing", async () => {
    delete process.env.RESEND_API_KEY;
    await expect(sendEmail({ to: "seller@example.com", subject: "s", bodyText: "b" })).rejects.toThrow(/RESEND_API_KEY is not configured/);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("sends a plain-text email via Resend with the configured from address", async () => {
    await sendEmail({ to: "seller@example.com", subject: "請求のお知らせ", bodyText: "お支払いに失敗しました。" });

    expect(sendMock).toHaveBeenCalledWith({
      from: "notifications@example.com",
      to: "seller@example.com",
      subject: "請求のお知らせ",
      text: "お支払いに失敗しました。",
    });
  });

  it("throws (never silently succeeds) when Resend resolves with an API-level error rather than rejecting", async () => {
    sendMock.mockResolvedValue({ data: null, error: { message: "domain not verified", statusCode: 403, name: "invalid_from_address" } });

    await expect(sendEmail({ to: "seller@example.com", subject: "s", bodyText: "b" })).rejects.toThrow(/domain not verified/);
  });
});
