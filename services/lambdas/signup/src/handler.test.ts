import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

class UserAlreadyExistsErrorFake extends Error {}

const createTenantUserMock = vi.fn();
const deleteTenantUserMock = vi.fn();

const claimSignupVerificationMock = vi.fn();
const createTrialTenantMock = vi.fn();
const deleteExpiredSignupVerificationsMock = vi.fn();
const deletePendingTenantMock = vi.fn();
const deleteSignupVerificationMock = vi.fn();
const getSignupVerificationMock = vi.fn();
const getServiceStateMock = vi.fn();
const takeCodeGuessMock = vi.fn();
const takeDailySlotMock = vi.fn(async (..._args: unknown[]) => true);
const setPendingTenantStripeCustomerIdMock = vi.fn();
const upsertSignupVerificationMock = vi.fn();
const findAuthUserIdByEmailMock = vi.fn();
const setUserPasswordMock = vi.fn();
const measureCapacityAdmissionMock = vi.fn().mockResolvedValue({ admitted: true, limitedBy: null, slots: 10, tenants: 0 });
vi.mock("@ai-ec/db", () => ({
  measureCapacityAdmission: (...args: unknown[]) => measureCapacityAdmissionMock(...args),
  findAuthUserIdByEmail: (...args: unknown[]) => findAuthUserIdByEmailMock(...args),
  claimSignupVerification: (...args: unknown[]) => claimSignupVerificationMock(...args),
  createTrialTenant: (...args: unknown[]) => createTrialTenantMock(...args),
  deleteExpiredSignupVerifications: (...args: unknown[]) => deleteExpiredSignupVerificationsMock(...args),
  deletePendingTenant: (...args: unknown[]) => deletePendingTenantMock(...args),
  deleteSignupVerification: (...args: unknown[]) => deleteSignupVerificationMock(...args),
  getSignupVerification: (...args: unknown[]) => getSignupVerificationMock(...args),
  getServiceState: (...args: unknown[]) => getServiceStateMock(...args),
  takeDailySlot: (...args: unknown[]) => takeDailySlotMock(...args),
  takeCodeGuess: (...args: unknown[]) => takeCodeGuessMock(...args),
  setPendingTenantStripeCustomerId: (...args: unknown[]) => setPendingTenantStripeCustomerIdMock(...args),
  upsertSignupVerification: (...args: unknown[]) => upsertSignupVerificationMock(...args),
}));

const OTP_PEPPER = "0123456789abcdef0123456789abcdef0123456789abcdef";
const getAppCredentialsMock = vi.fn();
const getDbMock = vi.fn(() => ({ db: true }));
const recordAuditLogMock = vi.fn();
const sendEmailMock = vi.fn();
const requireEnvMock = vi.fn((name: string) => {
  if (name === "ADMIN_APP_URL") return "https://admin.example";
  throw new Error(`unexpected env var ${name}`);
});
const customersCreateMock = vi.fn();
const checkoutSessionsCreateMock = vi.fn();
const pricesRetrieveMock = vi.fn();
const createStripeClientMock = vi.fn(() => ({
  customers: { create: customersCreateMock },
  checkout: { sessions: { create: checkoutSessionsCreateMock } },
  prices: { retrieve: pricesRetrieveMock },
}));
const resolvePlanPriceIdsMock = vi.fn((creds: { priceId: string }): Record<string, string> => ({ standard: creds.priceId }));
vi.mock("@ai-ec/lambda-shared", () => ({
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  requireCredentialFields: () => undefined,
  pricingConfigMismatches: () => [],
  getDb: () => getDbMock(),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  requireCloudFrontOrigin: () => null,
  requireEnv: (name: string) => requireEnvMock(name),
  sendEmail: (...args: unknown[]) => sendEmailMock(...args),
  createStripeClient: () => createStripeClientMock(),
  resolvePlanPriceIds: (...args: unknown[]) => resolvePlanPriceIdsMock(...(args as [{ priceId: string }])),
  createTenantUser: (...args: unknown[]) => createTenantUserMock(...args),
  deleteTenantUser: (...args: unknown[]) => deleteTenantUserMock(...args),
  setUserPassword: (...args: unknown[]) => setUserPasswordMock(...args),
  UserAlreadyExistsError: UserAlreadyExistsErrorFake,
}));

const { handler } = await import("./handler.js");

function makeEvent(body?: unknown, method = "POST", rawPath = "/signup") {
  return {
    body: body === undefined ? undefined : JSON.stringify(body),
    rawPath,
    requestContext: { http: { method } },
  } as never;
}

async function callHandler(body?: unknown, method = "POST", rawPath = "/signup") {
  return (await handler(makeEvent(body, method, rawPath))) as {
    statusCode: number;
    body?: string;
    headers?: Record<string, string>;
  };
}

function otpHash(email: string, code: string): string {
  return createHmac("sha256", OTP_PEPPER).update(`${email}:${code}`).digest("hex");
}

function validChallenge(email = "a@example.com", code = "123456") {
  return {
    email,
    codeHash: otpHash(email, code),
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    attempts: 0,
    resendAvailableAt: new Date(Date.now() - 1000),
  };
}

describe("public signup", () => {
  beforeEach(() => {
    process.env.PLATFORM_ENV = "dev";
    createTenantUserMock.mockReset();
    createTenantUserMock.mockResolvedValue({ userId: "auth-user-1" });
    deleteTenantUserMock.mockReset();
    deleteTenantUserMock.mockResolvedValue(undefined);

    claimSignupVerificationMock.mockReset();
    claimSignupVerificationMock.mockResolvedValue(true);
    getServiceStateMock.mockReset().mockResolvedValue({ serviceMode: "normal", signupsOpen: true, reason: null });
    createTrialTenantMock.mockReset();
    createTrialTenantMock.mockImplementation(async (_db: unknown, _name: string, options: { id: string }) => ({ id: options.id }));
    deleteExpiredSignupVerificationsMock.mockReset();
    deleteExpiredSignupVerificationsMock.mockResolvedValue(undefined);
    deletePendingTenantMock.mockReset();
    deletePendingTenantMock.mockResolvedValue(undefined);
    deleteSignupVerificationMock.mockReset();
    deleteSignupVerificationMock.mockResolvedValue(undefined);
    getSignupVerificationMock.mockReset();
    getSignupVerificationMock.mockResolvedValue(undefined);
    takeCodeGuessMock.mockReset();
    takeCodeGuessMock.mockResolvedValue(0);
    setPendingTenantStripeCustomerIdMock.mockReset();
    setPendingTenantStripeCustomerIdMock.mockResolvedValue(undefined);
    upsertSignupVerificationMock.mockReset();
    upsertSignupVerificationMock.mockResolvedValue(undefined);
    findAuthUserIdByEmailMock.mockReset().mockResolvedValue(undefined);
    setUserPasswordMock.mockReset().mockResolvedValue(undefined);

    recordAuditLogMock.mockReset();
    recordAuditLogMock.mockResolvedValue(undefined);
    sendEmailMock.mockReset();
    sendEmailMock.mockResolvedValue(undefined);

    getAppCredentialsMock.mockReset();
    getAppCredentialsMock.mockImplementation(async (channel: string) => {
      if (channel === "signup-otp") return { otpPepper: OTP_PEPPER };
      if (channel === "stripe") {
        return {
          secretKey: "sk_test_123",
          publishableKey: "pk_test_123",
          priceId: "price_1",
          webhookSigningSecret: "whsec_1",
        };
      }
      throw new Error(`unexpected channel ${channel}`);
    });

    customersCreateMock.mockReset();
    customersCreateMock.mockResolvedValue({ id: "cus_new" });
    checkoutSessionsCreateMock.mockReset();
    checkoutSessionsCreateMock.mockResolvedValue({ url: "https://checkout.stripe.example/session" });
    pricesRetrieveMock.mockReset();
    pricesRetrieveMock.mockResolvedValue({
      unit_amount: 9800,
      currency: "jpy",
      recurring: { interval: "month" },
    });
  });

  it("requires terms and a strong password before sending email", async () => {
    const res = await callHandler({
      action: "start",
      companyName: "Acme",
      email: "a@example.com",
      password: "weak",
      acceptedTerms: true,
    });
    expect(res.statusCode).toBe(400);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(createTenantUserMock).not.toHaveBeenCalled();
  });

  it("starts signup by storing only an HMAC challenge and sending SES email", async () => {
    const res = await callHandler({
      action: "start",
      companyName: "Acme",
      name: "Yamada Taro",
      email: "A@Example.com ",
      password: "Password!123",
      acceptedTerms: true,
    });

    expect(res.statusCode).toBe(200);
    expect(upsertSignupVerificationMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        email: "a@example.com",
        codeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        expiresAt: expect.any(Date),
        resendAvailableAt: expect.any(Date),
      }),
    );
    expect(sendEmailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "a@example.com",
        subject: expect.stringContaining("確認コード"),
      }),
    );
    expect(createTenantUserMock).not.toHaveBeenCalled();
    expect(createTrialTenantMock).not.toHaveBeenCalled();
    expect(customersCreateMock).not.toHaveBeenCalled();
  });

  it("rate limits verification-code reissue for the same email", async () => {
    getSignupVerificationMock.mockResolvedValue({
      ...validChallenge(),
      resendAvailableAt: new Date(Date.now() + 30_000),
    });

    const res = await callHandler({ action: "resend", email: "a@example.com" });

    expect(res.statusCode).toBe(429);
    expect(res.headers?.["Retry-After"]).toBeTruthy();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("never sends a resend OTP to an email without a live prior signup challenge", async () => {
    const response = await callHandler({ action: "resend", email: "new@example.com" });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body!)).toEqual({ error: "verification_not_started" });
    expect(upsertSignupVerificationMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("rejects forged inputs, pathological payloads and invalid emails before touching SES", async () => {
    const base = { action: "start", companyName: "Acme", password: "Password!123", acceptedTerms: true };
    for (const bad of [
      { ...base, email: { address: "a@example.com" } },
      { ...base, email: "not-a-real-email" },
      { ...base, email: "a@example.com", companyName: "X".repeat(200) },
      { ...base, email: "a@example.com", password: "P".repeat(200) + "!a1" },
    ]) {
      expect((await callHandler(bad)).statusCode).toBe(400);
    }
    expect((await callHandler(null)).statusCode).toBe(400);
    expect((await callHandler({ ...base, email: "a@example.com", padding: "z".repeat(17000) })).statusCode).toBe(413);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("deletes the challenge if SES cannot deliver the verification email", async () => {
    sendEmailMock.mockRejectedValueOnce(new Error("SES down"));

    const res = await callHandler({
      action: "start",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      acceptedTerms: true,
    });

    expect(res.statusCode).toBe(503);
    expect(deleteSignupVerificationMock).toHaveBeenCalledWith(expect.anything(), "a@example.com");
  });

  it("rejects a bad OTP, increments attempts, and creates no customer identity", async () => {
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge("a@example.com", "123456"));

    const res = await callHandler({
      action: "confirm",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "654321",
      acceptedTerms: true,
    });

    expect(res.statusCode).toBe(400);
    expect(takeCodeGuessMock).toHaveBeenCalledWith(expect.anything(), "a@example.com", 5);
    expect(createTenantUserMock).not.toHaveBeenCalled();
    expect(createTrialTenantMock).not.toHaveBeenCalled();
  });

  it("refuses a signup the remaining capacity cannot hold at its plan's limits (V14.2)", async () => {
    measureCapacityAdmissionMock.mockResolvedValueOnce({ admitted: false, limitedBy: "dbBytes", slots: 0, tenants: 180 });
    const start = await callHandler({ action: "start", companyName: "Acme", email: "a@example.com", password: "Password!123", acceptedTerms: true, plan: "pro" });
    expect(start.statusCode).toBe(503);
    expect(JSON.parse(start.body as string)).toMatchObject({ error: "signups_paused" });
    expect(measureCapacityAdmissionMock).toHaveBeenLastCalledWith(expect.anything(), "pro");
    expect(upsertSignupVerificationMock).not.toHaveBeenCalled();
  });

  it("while signups are paused (V14.1), sends no code and creates nothing, without revealing why", async () => {
    getServiceStateMock.mockResolvedValue({ serviceMode: "protect", signupsOpen: false, reason: "利用可能資金が不足しています(¥-1,000)" });
    const start = await callHandler({ action: "start", companyName: "Acme", email: "a@example.com", password: "Password!123", acceptedTerms: true });
    expect(start.statusCode).toBe(503);
    expect(JSON.parse(start.body as string)).toMatchObject({ error: "signups_paused" });
    expect(start.body).not.toContain("資金");
    expect(upsertSignupVerificationMock).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();

    // A code issued before the pause can't be used to open an account during it.
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge());
    const confirm = await callHandler({
      action: "confirm",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "123456",
      acceptedTerms: true,
    });
    expect(confirm.statusCode).toBe(503);
    expect(claimSignupVerificationMock).not.toHaveBeenCalled();
    expect(createTenantUserMock).not.toHaveBeenCalled();
    expect(createTrialTenantMock).not.toHaveBeenCalled();
  });

  it("atomically consumes a valid OTP before creating the Supabase user and a card-free trial tenant", async () => {
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge());

    const res = await callHandler({
      action: "confirm",
      companyName: "Acme",
      name: "Yamada Taro",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "123456",
      acceptedTerms: true,
    });

    expect(res.statusCode).toBe(200);
    expect(claimSignupVerificationMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        email: "a@example.com",
        codeHash: otpHash("a@example.com", "123456"),
      }),
    );

    expect(createTenantUserMock).toHaveBeenCalledTimes(1);
    const [createdEmail, createdPassword, tenantId] = createTenantUserMock.mock.calls[0]!;
    expect(createdEmail).toBe("a@example.com");
    expect(createdPassword).toBe("Password!123");
    expect(tenantId).toBeTruthy();

    expect(createTrialTenantMock).toHaveBeenCalledWith(
      expect.anything(),
      "Acme",
      { id: tenantId, contactEmail: "a@example.com", plan: "standard", authUserId: "auth-user-1", trialEndsAt: expect.any(Date) },
    );
    const { trialEndsAt } = createTrialTenantMock.mock.calls[0]![2] as { trialEndsAt: Date };
    const trialMs = trialEndsAt.getTime() - Date.now();
    expect(trialMs).toBeGreaterThan(29.9 * 86_400_000);
    expect(trialMs).toBeLessThanOrEqual(30 * 86_400_000);
    expect(recordAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId,
        action: "terms_accepted",
        after: { termsVersion: "2026-10-03", privacyVersion: "2026-12-30" },
      }),
    );
    // Card-free trial: nothing is created in Stripe at signup.
    expect(customersCreateMock).not.toHaveBeenCalled();
    expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
    expect(JSON.parse(res.body!)).toEqual({ trialEndsAt: trialEndsAt.toISOString() });
  });

  it("rejects an unconfigured paid tier before consuming OTP or creating an account", async () => {
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge());
    // Only Standard has a live Price. No fallback to its price for Starter/Pro.
    resolvePlanPriceIdsMock.mockReturnValueOnce({ standard: "price_1" });

    const res = await callHandler({
      action: "confirm",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "123456",
      acceptedTerms: true,
      plan: "pro",
    });

    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body!)).toEqual({ error: "plan_not_available", plan: "pro" });
    expect(claimSignupVerificationMock).not.toHaveBeenCalled();
    expect(createTenantUserMock).not.toHaveBeenCalled();
    expect(createTrialTenantMock).not.toHaveBeenCalled();
    expect(customersCreateMock).not.toHaveBeenCalled();
  });

  it("persists the requested plan on the trial tenant so payment later charges that tier", async () => {
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge());
    resolvePlanPriceIdsMock.mockReturnValueOnce({ standard: "price_1", pro: "price_pro" });

    const res = await callHandler({
      action: "confirm",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "123456",
      acceptedTerms: true,
      plan: "pro",
    });

    expect(res.statusCode).toBe(200);
    expect(createTrialTenantMock).toHaveBeenCalledWith(expect.anything(), "Acme", expect.objectContaining({ plan: "pro" }));
    expect(checkoutSessionsCreateMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown plan name before creating any account or tenant row", async () => {
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge());

    const res = await callHandler({
      action: "confirm",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "123456",
      acceptedTerms: true,
      plan: "enterprise-deluxe",
    });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body!)).toEqual({ error: "unknown_plan", plan: "enterprise-deluxe" });
    expect(createTenantUserMock).not.toHaveBeenCalled();
    expect(createTrialTenantMock).not.toHaveBeenCalled();
  });

  it("compensates by deleting the Supabase user if tenant/audit persistence fails", async () => {
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge());
    recordAuditLogMock.mockRejectedValueOnce(new Error("audit write failed"));

    const res = await callHandler({
      action: "confirm",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "123456",
      acceptedTerms: true,
    });

    expect(res.statusCode).toBe(500);
    expect(deletePendingTenantMock).toHaveBeenCalled();
    expect(deleteTenantUserMock).toHaveBeenCalledWith("auth-user-1");
    expect(customersCreateMock).not.toHaveBeenCalled();
  });

  it("returns already_registered when Supabase already has an account for the email", async () => {
    getSignupVerificationMock.mockResolvedValueOnce(validChallenge());
    createTenantUserMock.mockRejectedValueOnce(new UserAlreadyExistsErrorFake("exists"));

    const res = await callHandler({
      action: "confirm",
      companyName: "Acme",
      email: "a@example.com",
      password: "Password!123",
      confirmationCode: "123456",
      acceptedTerms: true,
    });

    expect(res.statusCode).toBe(409);
    expect(createTrialTenantMock).not.toHaveBeenCalled();
  });

  it("returns the live Stripe price metadata publicly", async () => {
    const res = await callHandler(undefined, "GET", "/public/pricing");
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({
      unitAmount: 9800,
      currency: "jpy",
      interval: "month",
      trialDays: 30,
      live: false,
    });
  });

  it("blocks production acquisition if Stripe is still test mode", async () => {
    process.env.PLATFORM_ENV = "prod";
    const res = await callHandler(undefined, "GET", "/public/pricing");
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body!)).toEqual({ error: "billing_not_live" });
  });

  describe("password reset", () => {
    const resetHash = (email: string, code: string) => otpHash(`password-reset ${email}`, code);
    const resetChallenge = (email = "a@example.com", code = "123456") => ({
      email: `password-reset ${email}`,
      codeHash: resetHash(email, code),
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      attempts: 0,
      resendAvailableAt: new Date(Date.now() - 1000),
    });

    it("emails a code to an existing account, storing only its HMAC under a reset-only key", async () => {
      findAuthUserIdByEmailMock.mockResolvedValue("user-1");
      const res = await callHandler({ action: "reset_start", email: " A@Example.com" });
      expect(res.statusCode).toBe(200);
      const stored = upsertSignupVerificationMock.mock.calls[0]![1] as { email: string; codeHash: string };
      expect(stored.email).toBe("password-reset a@example.com");
      const mail = sendEmailMock.mock.calls[0]![0] as { to: string; subject: string; bodyText: string };
      expect(mail.to).toBe("a@example.com");
      expect(mail.subject).toContain("パスワード再設定");
      const code = /確認コード: (\d{6})/.exec(mail.bodyText)![1]!;
      expect(stored.codeHash).toBe(resetHash("a@example.com", code));
      // A signup code for the same address would hash differently.
      expect(stored.codeHash).not.toBe(otpHash("a@example.com", code));
      expect(mail.bodyText).not.toMatch(/https?:\/\//);
    });

    it("answers the same for an unknown address but sends nothing", async () => {
      const res = await callHandler({ action: "reset_start", email: "nobody@example.com" });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body!)).toEqual({ sent: true });
      expect(upsertSignupVerificationMock).toHaveBeenCalledTimes(1);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("rate limits a second request within the cooldown, account or not", async () => {
      getSignupVerificationMock.mockResolvedValue({
        ...resetChallenge(),
        resendAvailableAt: new Date(Date.now() + 30_000),
      });
      const res = await callHandler({ action: "reset_start", email: "a@example.com" });
      expect(res.statusCode).toBe(429);
      expect(findAuthUserIdByEmailMock).not.toHaveBeenCalled();
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("drops the challenge when the email cannot be sent", async () => {
      findAuthUserIdByEmailMock.mockResolvedValue("user-1");
      sendEmailMock.mockRejectedValue(new Error("resend down"));
      const res = await callHandler({ action: "reset_start", email: "a@example.com" });
      expect(res.statusCode).toBe(503);
      expect(deleteSignupVerificationMock).toHaveBeenCalledWith(expect.anything(), "password-reset a@example.com");
    });

    it("sets the new password once a valid code is claimed", async () => {
      getSignupVerificationMock.mockResolvedValue(resetChallenge());
      findAuthUserIdByEmailMock.mockResolvedValue("user-1");
      const res = await callHandler({
        action: "reset_confirm",
        email: "a@example.com",
        confirmationCode: "123456",
        password: "NewPassword!234",
      });
      expect(res.statusCode).toBe(200);
      expect(getSignupVerificationMock).toHaveBeenCalledWith(expect.anything(), "password-reset a@example.com");
      expect(claimSignupVerificationMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ email: "password-reset a@example.com", codeHash: resetHash("a@example.com", "123456") }),
      );
      expect(setUserPasswordMock).toHaveBeenCalledWith("user-1", "NewPassword!234");
      expect(recordAuditLogMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "password_reset" }));
    });

    it("rejects a wrong code, counts the attempt and changes nothing", async () => {
      getSignupVerificationMock.mockResolvedValue(resetChallenge());
      const res = await callHandler({
        action: "reset_confirm",
        email: "a@example.com",
        confirmationCode: "654321",
        password: "NewPassword!234",
      });
      expect(res.statusCode).toBe(400);
      expect(takeCodeGuessMock).toHaveBeenCalledWith(expect.anything(), "password-reset a@example.com", 5);
      expect(claimSignupVerificationMock).not.toHaveBeenCalled();
      expect(setUserPasswordMock).not.toHaveBeenCalled();
    });

    it("never accepts a signup code as a reset code", async () => {
      // A signup challenge's hash, even if it were somehow stored under the reset key.
      getSignupVerificationMock.mockResolvedValue({ ...resetChallenge(), codeHash: otpHash("a@example.com", "123456") });
      const res = await callHandler({
        action: "reset_confirm",
        email: "a@example.com",
        confirmationCode: "123456",
        password: "NewPassword!234",
      });
      expect(res.statusCode).toBe(400);
      expect(setUserPasswordMock).not.toHaveBeenCalled();
    });

    it("rejects a weak password before looking at the code", async () => {
      const res = await callHandler({
        action: "reset_confirm",
        email: "a@example.com",
        confirmationCode: "123456",
        password: "short",
      });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body!)).toEqual({ error: "weak_password" });
      expect(getSignupVerificationMock).not.toHaveBeenCalled();
    });

    it("locks after too many attempts and refuses an expired code", async () => {
      // The right code, but no guess left: it is not even compared.
      takeCodeGuessMock.mockResolvedValueOnce(null);
      getSignupVerificationMock.mockResolvedValue(resetChallenge());
      const locked = await callHandler({
        action: "reset_confirm", email: "a@example.com", confirmationCode: "123456", password: "NewPassword!234",
      });
      expect(locked.statusCode).toBe(429);
      getSignupVerificationMock.mockResolvedValue({ ...resetChallenge(), expiresAt: new Date(Date.now() - 1) });
      const expired = await callHandler({
        action: "reset_confirm", email: "a@example.com", confirmationCode: "123456", password: "NewPassword!234",
      });
      expect(expired.statusCode).toBe(400);
      expect(setUserPasswordMock).not.toHaveBeenCalled();
    });

    it("mails no more codes to an address once the day's are gone, known or not, and says how long", async () => {
      takeDailySlotMock.mockResolvedValue(false);
      for (const userId of ["user-1", undefined]) {
        findAuthUserIdByEmailMock.mockResolvedValue(userId);
        const res = await callHandler({ action: "reset_start", email: "a@example.com" });
        expect(res.statusCode).toBe(429);
        const { retryAfterSeconds } = JSON.parse(res.body!);
        expect(retryAfterSeconds).toBeGreaterThan(0);
        expect(retryAfterSeconds).toBeLessThanOrEqual(86_400);
      }
      expect(sendEmailMock).not.toHaveBeenCalled();
      // What is counted by is not the address itself.
      expect(JSON.stringify(takeDailySlotMock.mock.calls.at(-1)!.slice(1))).not.toContain("example.com");
      takeDailySlotMock.mockResolvedValue(true);
    });

    it("is not closed by the signup pause", async () => {
      getServiceStateMock.mockResolvedValue({ serviceMode: "degraded", signupsOpen: false, reason: "x" });
      findAuthUserIdByEmailMock.mockResolvedValue("user-1");
      const res = await callHandler({ action: "reset_start", email: "a@example.com" });
      expect(res.statusCode).toBe(200);
      expect(sendEmailMock).toHaveBeenCalled();
    });
  });
});
