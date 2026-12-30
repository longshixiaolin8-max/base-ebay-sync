import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { isPlanId, jstDayWindowStart, sellablePlanIds } from "@ai-ec/core";
import {
  claimSignupVerification,
  createTrialTenant,
  deleteExpiredSignupVerifications,
  deletePendingTenant,
  deleteSignupVerification,
  findAuthUserIdByEmail,
  getServiceState,
  measureCapacityAdmission,
  getSignupVerification,
  takeCodeGuess,
  takeDailySlot,
  type Database,
  upsertSignupVerification,
} from "@ai-ec/db";
import {
  createStripeClient,
  createTenantUser,
  deleteTenantUser,
  getAppCredentials,
  getDb,
  recordAuditLog,
  pricingConfigMismatches,
  requireCredentialFields,
  requireCloudFrontOrigin,
  resolvePlanPriceIds,
  sendEmail,
  setUserPassword,
  UserAlreadyExistsError,
  type StripeAppCredentials,
} from "@ai-ec/lambda-shared";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";

interface SignupCredentials {
  otpPepper?: string;
}

interface SignupRequestBody {
  action?: "start" | "confirm" | "resend" | "reset_start" | "reset_confirm";
  companyName?: string;
  name?: string;
  email?: string;
  password?: string;
  confirmationCode?: string;
  acceptedTerms?: boolean;
  /** Multi-tier commercial launch: which plan to check out for. Optional and defaults to
   *  "standard" (see confirmSignup) so an older frontend build that never sends this field
   *  still works exactly as before. */
  plan?: string;
}

type JsonResult = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
};

function json(
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): JsonResult {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  };
}

const FREE_TRIAL_DAYS = 30;
// What the consent record says the shop agreed to: the versions the pages show
// (apps/admin/lib/legal-config.ts, checked by its test).
const TERMS_VERSION = "2026-10-03";
const PRIVACY_VERSION = "2026-12-30";
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
/** Codes mailed to one address a day. Each brings new guesses, and a mail to someone who may not have asked. */
const OTP_MAILS_PER_DAY = 20;
const PUBLIC_PRICING_CACHE_MS = 5 * 60 * 1000;
const MAX_SIGNUP_BODY_BYTES = 16 * 1024;

// These are API boundaries, not UI-only restrictions. JSON bodies are untrusted
// at runtime even though they are cast as SignupRequestBody in TypeScript.
function validEmail(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const email = value.trim();
  if (email.length > 254) return false;
  const parts = email.split("@");
  return parts.length === 2 && parts[0]!.length >= 1 && parts[0]!.length <= 64 &&
    /^[^\s@<>]+$/.test(parts[0]!) &&
    /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(parts[1]!) &&
    parts[1]!.includes(".") && !parts[1]!.includes("..");
}

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length >= 1 && value.trim().length <= max;
}

let pricingCache:
  | {
      key: string;
      expiresAt: number;
      value: {
        unitAmount: number;
        currency: string;
        interval: string;
        trialDays: number;
        live: boolean;
      };
    }
  | undefined;

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function assertLiveBillingInProd(creds: StripeAppCredentials): JsonResult | null {
  if (process.env.PLATFORM_ENV === "prod" && !creds.secretKey.startsWith("sk_live_")) {
    console.error("signup: production signup blocked because Stripe is not using a live secret key");
    return json(503, { error: "billing_not_live" });
  }
  return null;
}

function validSignupPassword(password: unknown): password is string {
  return (
    typeof password === "string" &&
    password.length >= 12 &&
    password.length <= 128 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /[0-9]/.test(password) &&
    /[^A-Za-z0-9]/.test(password)
  );
}

async function otpPepper(): Promise<string> {
  const creds = await getAppCredentials<SignupCredentials>("signup-otp");
  if (!creds.otpPepper || creds.otpPepper.length < 24) {
    throw new Error("signup otpPepper is not configured");
  }
  return creds.otpPepper;
}

function hashOtp(email: string, code: string, pepper: string): string {
  return createHmac("sha256", pepper).update(`${email}:${code}`).digest("hex");
}

function hashesEqual(left: string, right: string): boolean {
  try {
    const a = Buffer.from(left, "hex");
    const b = Buffer.from(right, "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** The address is kept only as a hash. */
function takeMail(db: Database, key: string, pepper: string, now: Date): Promise<boolean> {
  return takeDailySlot(db, `code-mail:${createHmac("sha256", pepper).update(key).digest("hex")}`, OTP_MAILS_PER_DAY, now);
}

function mailsSpent(now: Date): JsonResult {
  const retryAfterSeconds = Math.ceil((jstDayWindowStart(now).getTime() + 86_400_000 - now.getTime()) / 1000);
  return json(429, { error: "verification_rate_limited", retryAfterSeconds }, { "Retry-After": String(retryAfterSeconds) });
}

async function issueVerificationCode(email: string): Promise<JsonResult> {
  const db = getDb();
  const now = new Date();
  await deleteExpiredSignupVerifications(db, now);
  const existing = await getSignupVerification(db, email);
  if (existing && existing.resendAvailableAt.getTime() > now.getTime()) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.resendAvailableAt.getTime() - now.getTime()) / 1000),
    );
    return json(
      429,
      { error: "verification_rate_limited", retryAfterSeconds },
      { "Retry-After": String(retryAfterSeconds) },
    );
  }

  const pepper = await otpPepper();
  if (!(await takeMail(db, email, pepper, now))) return mailsSpent(now);
  const code = String(randomInt(100000, 1_000_000));
  await upsertSignupVerification(db, {
    email,
    codeHash: hashOtp(email, code, pepper),
    expiresAt: new Date(now.getTime() + OTP_TTL_MS),
    resendAvailableAt: new Date(now.getTime() + OTP_RESEND_COOLDOWN_MS),
  });

  try {
    await sendEmail({
      to: email,
      subject: "BASE eBay Sync メール確認コード",
      bodyText: [
        "BASE eBay Sync の新規登録確認コードです。",
        "",
        `確認コード: ${code}`,
        "",
        "このコードは10分間有効です。",
        "心当たりがない場合は、このメールを無視してください。",
      ].join("\n"),
    });
  } catch (err) {
    await deleteSignupVerification(db, email).catch(() => {});
    console.error("signup: SES verification email failed", (err as Error).message);
    return json(503, { error: "verification_email_unavailable" });
  }

  return json(200, { confirmationRequired: true, email });
}

async function startSignup(body: SignupRequestBody): Promise<JsonResult> {
  if (!validText(body.companyName, 120) || !validEmail(body.email) ||
      (body.name !== undefined && !validText(body.name, 120)) ||
      !validSignupPassword(body.password) || body.acceptedTerms !== true) {
    return json(400, { error: "missing_fields_or_terms" });
  }
  const companyName = body.companyName.trim();
  const email = normalizeEmail(body.email);
  const password = body.password;

  if (!companyName || !email || !validSignupPassword(password) || body.acceptedTerms !== true) {
    return json(400, { error: "missing_fields_or_terms" });
  }

  const requested = body.plan ?? "standard";
  const paused = await signupsPaused(isPlanId(requested) ? requested : "standard");
  if (paused) return paused;

  // No tenant, Cognito identity, Stripe Customer, or password is persisted before email
  // ownership is proven. This keeps arbitrary anonymous traffic out of all durable
  // commercial/customer stores.
  return issueVerificationCode(email);
}

/**
 * V14.1: the capacity governor closes signups while a resource is near its limit (an
 * upgrade is pending) or funds are short, so that existing customers keep their service.
 * V14.2: and each signup is admitted only if the capacity left now still holds one more
 * tenant of its plan at that plan's limits (measureCapacityAdmission), so the number of
 * tenants follows the real remaining capacity instead of a fixed cap.
 * The public answer never includes the internal reason (it can mention money).
 */
async function signupsPaused(plan: string): Promise<JsonResult | null> {
  const db = getDb();
  const state = await getServiceState(db);
  if (state.signupsOpen) {
    const admission = await measureCapacityAdmission(db, plan);
    if (admission.admitted) return null;
    console.warn("signup: refused for capacity", JSON.stringify({ plan, limitedBy: admission.limitedBy, tenants: admission.tenants }));
  }
  return json(503, {
    error: "signups_paused",
    message: "ただいま、ご利用中のお客様のサービス品質を守るため、新規のお申し込みを一時停止しています。時間をおいて再度お試しください。",
  });
}

async function resendConfirmation(body: SignupRequestBody): Promise<JsonResult> {
  if (!validEmail(body.email)) return json(400, { error: "email_required" });
  const email = normalizeEmail(body.email);
  // Otherwise the "resend" action becomes a second publicly accessible
  // arbitrary-recipient SES sender that skips the start-form validation.
  const existing = await getSignupVerification(getDb(), email);
  if (!existing || existing.expiresAt.getTime() <= Date.now()) {
    return json(400, { error: "verification_not_started" });
  }
  const response = await issueVerificationCode(email);
  if (response.statusCode === 200) {
    return json(200, { resent: true, email });
  }
  return response;
}

async function confirmSignup(body: SignupRequestBody): Promise<JsonResult> {
  if (!validText(body.companyName, 120) ||
      (body.name !== undefined && !validText(body.name, 120)) ||
      !validEmail(body.email) ||
      !validSignupPassword(body.password) ||
      typeof body.confirmationCode !== "string" ||
      !/^\d{6}$/.test(body.confirmationCode.trim()) ||
      body.acceptedTerms !== true) {
    return json(400, { error: "confirmation_required" });
  }
  const companyName = body.companyName.trim();
  const name = body.name?.trim();
  const email = normalizeEmail(body.email);
  const password = body.password;
  const code = body.confirmationCode.trim();
  const plan = body.plan ?? "standard";

  if (
    !companyName ||
    !email ||
    !/^\d{6}$/.test(code) ||
    !validSignupPassword(password) ||
    body.acceptedTerms !== true
  ) {
    return json(400, { error: "confirmation_required" });
  }
  // Validated before any Cognito user/tenant row is created below -- an invalid plan name
  // fails fast with no side effects to roll back, unlike every check after account creation.
  if (!isPlanId(plan) || !sellablePlanIds().includes(plan)) {
    return json(400, { error: "unknown_plan", plan });
  }

  const db = getDb();
  const verification = await getSignupVerification(db, email);
  if (!verification) return json(400, { error: "confirmation_invalid_or_expired" });

  const now = new Date();
  if (verification.expiresAt.getTime() <= now.getTime()) {
    await deleteSignupVerification(db, email);
    return json(400, { error: "confirmation_invalid_or_expired" });
  }
  const guessesBefore = await takeCodeGuess(db, email, OTP_MAX_ATTEMPTS);
  if (guessesBefore === null) return json(429, { error: "confirmation_locked" });

  const expectedHash = hashOtp(email, code, await otpPepper());
  if (!hashesEqual(expectedHash, verification.codeHash)) {
    const remainingAttempts = Math.max(0, OTP_MAX_ATTEMPTS - guessesBefore - 1);
    return json(400, { error: "confirmation_invalid_or_expired", remainingAttempts });
  }

  // Price configuration is checked before consuming the one-time code, creating
  // a Cognito identity or writing a tenant. A requested paid tier must never
  // silently check out at Standard's price when no real Stripe Price exists.
  const stripeCreds = await getAppCredentials<StripeAppCredentials>("stripe");
  const liveBillingError = assertLiveBillingInProd(stripeCreds);
  if (liveBillingError) return liveBillingError;
  const priceId = resolvePlanPriceIds(stripeCreds)[plan];
  if (!priceId) return json(409, { error: "plan_not_available", plan });

  // Checked again here: signups may have closed between the code being sent and used.
  const paused = await signupsPaused(plan);
  if (paused) return paused;

  const claimed = await claimSignupVerification(db, {
    email,
    codeHash: expectedHash,
    now,
  });
  if (!claimed) return json(409, { error: "confirmation_already_used" });

  const tenantId = randomUUID();
  // name isn't passed to Supabase today -- Cognito's "name" attribute had no reader
  // anywhere in this codebase either, so this is unchanged behavior, not a regression.
  void name;

  let authUserId: string;
  try {
    const created = await createTenantUser(email, password, tenantId);
    authUserId = created.userId;
  } catch (err) {
    if (err instanceof UserAlreadyExistsError) {
      return json(409, { error: "already_registered" });
    }
    throw err;
  }

  // Card-free free trial: the tenant is usable right away and no Stripe object is created
  // here at all. Payment is collected later from the billing page (POST
  // /admin/billing/checkout-session), at the latest once the trial ends and admin-api's
  // billing gate starts returning 402 for everything else.
  const trialEndsAt = new Date(now.getTime() + FREE_TRIAL_DAYS * 24 * 60 * 60 * 1000);
  try {
    await createTrialTenant(db, companyName, { id: tenantId, contactEmail: email, plan, authUserId, trialEndsAt });
    await recordAuditLog(db, {
      tenantId,
      actor: `signup:${email}`,
      action: "terms_accepted",
      entityType: "tenant",
      entityId: tenantId,
      after: { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION },
    });
  } catch (err) {
    await deletePendingTenant(db, tenantId).catch(() => {});
    await deleteTenantUser(authUserId).catch(() => {});
    throw err;
  }

  return json(200, { trialEndsAt: trialEndsAt.toISOString() });
}

/**
 * Password reset, app-owned rather than Supabase's recovery email: that email can't be
 * edited without custom SMTP (it sends a link, while the reset page takes a code), and the
 * built-in sender only delivers to the project's team members, so customers would never get
 * it. The code lives in signup_verifications under a key no real address can take (it has
 * a space, which validEmail rejects), and its HMAC is bound to the purpose too, so a signup
 * code can never be spent as a reset code or the other way round.
 */
function resetKey(email: string): string {
  return `password-reset ${email}`;
}

function hashResetCode(email: string, code: string, pepper: string): string {
  return hashOtp(resetKey(email), code, pepper);
}

async function startPasswordReset(body: SignupRequestBody): Promise<JsonResult> {
  if (!validEmail(body.email)) return json(400, { error: "email_required" });
  const email = normalizeEmail(body.email);
  const key = resetKey(email);
  const db = getDb();
  const now = new Date();
  await deleteExpiredSignupVerifications(db, now);
  const existing = await getSignupVerification(db, key);
  if (existing && existing.resendAvailableAt.getTime() > now.getTime()) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.resendAvailableAt.getTime() - now.getTime()) / 1000),
    );
    return json(
      429,
      { error: "verification_rate_limited", retryAfterSeconds },
      { "Retry-After": String(retryAfterSeconds) },
    );
  }

  // The same answer, and the same rate-limit row, whether or not an account exists:
  // otherwise this endpoint would tell anyone which addresses are registered. Only an
  // existing account is actually sent a code.
  const pepper = await otpPepper();
  if (!(await takeMail(db, key, pepper, now))) return mailsSpent(now);
  const userId = await findAuthUserIdByEmail(db, email);
  const code = String(randomInt(100000, 1_000_000));
  await upsertSignupVerification(db, {
    email: key,
    codeHash: userId ? hashResetCode(email, code, pepper) : hashResetCode(email, randomUUID(), pepper),
    expiresAt: new Date(now.getTime() + OTP_TTL_MS),
    resendAvailableAt: new Date(now.getTime() + OTP_RESEND_COOLDOWN_MS),
  });
  if (!userId) return json(200, { sent: true });

  try {
    await sendEmail({
      to: email,
      subject: "BASE eBay Sync パスワード再設定の確認コード",
      bodyText: [
        "BASE eBay Sync のパスワード再設定の確認コードです。",
        "",
        `確認コード: ${code}`,
        "",
        "このコードは10分間有効です。",
        "心当たりがない場合は、このメールを無視してください。パスワードは変わりません。",
      ].join("\n"),
    });
  } catch (err) {
    await deleteSignupVerification(db, key).catch(() => {});
    console.error("signup: password reset email failed", (err as Error).message);
    return json(503, { error: "verification_email_unavailable" });
  }
  return json(200, { sent: true });
}

async function confirmPasswordReset(body: SignupRequestBody): Promise<JsonResult> {
  if (!validEmail(body.email) ||
      typeof body.confirmationCode !== "string" ||
      !/^\d{6}$/.test(body.confirmationCode.trim())) {
    return json(400, { error: "confirmation_required" });
  }
  if (!validSignupPassword(body.password)) return json(400, { error: "weak_password" });
  const email = normalizeEmail(body.email);
  const code = body.confirmationCode.trim();
  const key = resetKey(email);
  const db = getDb();
  const now = new Date();

  const verification = await getSignupVerification(db, key);
  if (!verification) return json(400, { error: "confirmation_invalid_or_expired" });
  if (verification.expiresAt.getTime() <= now.getTime()) {
    await deleteSignupVerification(db, key);
    return json(400, { error: "confirmation_invalid_or_expired" });
  }
  const guessesBefore = await takeCodeGuess(db, key, OTP_MAX_ATTEMPTS);
  if (guessesBefore === null) return json(429, { error: "confirmation_locked" });
  const expectedHash = hashResetCode(email, code, await otpPepper());
  if (!hashesEqual(expectedHash, verification.codeHash)) {
    const remainingAttempts = Math.max(0, OTP_MAX_ATTEMPTS - guessesBefore - 1);
    return json(400, { error: "confirmation_invalid_or_expired", remainingAttempts });
  }
  const claimed = await claimSignupVerification(db, {
    email: key,
    codeHash: expectedHash,
    now,
  });
  if (!claimed) return json(409, { error: "confirmation_already_used" });

  const userId = await findAuthUserIdByEmail(db, email);
  if (!userId) return json(400, { error: "confirmation_invalid_or_expired" });
  await setUserPassword(userId, body.password);
  await recordAuditLog(db, {
    tenantId: null,
    actor: `password-reset:${email}`,
    action: "password_reset",
    entityType: "auth_user",
    entityId: userId,
  }).catch((err: unknown) => console.error("signup: password reset audit log failed", (err as Error).message));
  return json(200, { passwordReset: true });
}

async function publicPricing(): Promise<JsonResult> {
  const stripeCreds = await getAppCredentials<StripeAppCredentials>("stripe");
  requireCredentialFields("STRIPE_APP_CREDENTIALS", stripeCreds, ["secretKey", "priceId"]);
  // A key copied from the Stripe dashboard while still masked ("sk_live_••••") or with a
  // stray newline/space/full-width char can't go in an HTTP header; the SDK then reports a
  // misleading "connection to Stripe" error. Say what is actually wrong instead.
  if (!/^[A-Za-z0-9_]+$/.test(stripeCreds.secretKey)) {
    throw new Error(
      "STRIPE_APP_CREDENTIALS.secretKey contains characters other than letters/digits/underscore " +
        "(masked '•' copied from the dashboard, whitespace or a full-width character?)",
    );
  }
  const liveBillingError = assertLiveBillingInProd(stripeCreds);
  if (liveBillingError) return liveBillingError;

  const live = stripeCreds.secretKey.startsWith("sk_live_");
  // Prices are charged from STRIPE_APP_CREDENTIALS; the UI, limits and revenue figures come
  // from the Pricing Registry. Say loudly when the two disagree (no secrets in the message).
  const mismatches = pricingConfigMismatches(stripeCreds);
  if (mismatches.length > 0) console.error("signup: STRIPE_APP_CREDENTIALS disagrees with the pricing registry", mismatches.join("; "));
  const cacheKey = `${live ? "live" : "test"}:${stripeCreds.priceId}`;
  if (pricingCache?.key === cacheKey && pricingCache.expiresAt > Date.now()) {
    return json(200, pricingCache.value);
  }

  const stripe = createStripeClient(stripeCreds);
  const price = await stripe.prices.retrieve(stripeCreds.priceId);
  if (price.unit_amount == null || !price.recurring) {
    return json(503, { error: "billing_price_invalid" });
  }

  const value = {
    unitAmount: price.unit_amount,
    currency: price.currency,
    interval: price.recurring.interval,
    trialDays: FREE_TRIAL_DAYS,
    live,
  };
  pricingCache = { key: cacheKey, expiresAt: Date.now() + PUBLIC_PRICING_CACHE_MS, value };
  return json(200, value);
}

/** One log line that says *which* layer failed -- env-var config vs. a Stripe API rejection
 *  (and Stripe's own type/code/status, e.g. `resource_missing` for a price that doesn't exist
 *  in the key's account/mode, `authentication_error` for a truncated or revoked key) --
 *  without ever including credential values. */
function describePricingError(err: unknown): string {
  const e = err as {
    message?: string;
    type?: string;
    code?: string;
    statusCode?: number;
    param?: string;
    detail?: { message?: string };
  };
  if (typeof e?.type === "string" && e.type.startsWith("Stripe")) {
    // StripeConnectionError keeps the real cause (DNS failure, invalid header char, ...) in `detail`.
    const cause = e.detail?.message ? ` (cause: ${e.detail.message})` : "";
    return `stripe_api_error type=${e.type} code=${e.code ?? "-"} status=${e.statusCode ?? "-"} param=${e.param ?? "-"}: ${e.message ?? ""}${cause}`;
  }
  return `config_or_runtime_error: ${e?.message ?? String(err)}`;
}

/**
 * Public acquisition endpoint. There is no Supabase client-side self-signup flow --
 * accounts are only ever created here, server-side, via the service-role admin API.
 *
 * start/resend: issue a short-lived SES OTP and persist only its HMAC.
 * confirm: atomically consumes the valid OTP, then creates the Supabase user + tenant + Stripe.
 * GET /public/pricing: returns non-secret Stripe recurring-price metadata.
 */
export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const cloudFrontRejection = requireCloudFrontOrigin(event);
  if (cloudFrontRejection) return cloudFrontRejection;

  const method = event.requestContext?.http?.method ?? "POST";
  const path = event.rawPath ?? "/signup";

  if (method === "GET" && path === "/public/pricing") {
    try {
      return await publicPricing();
    } catch (err) {
      console.error("signup: public pricing failed", describePricingError(err));
      return json(503, { error: "pricing_unavailable" });
    }
  }

  // API Gateway's general body maximum is much larger than an OTP request
  // needs. Reject oversized and non-object payloads before any SES/DB work.
  if (event.body && Buffer.byteLength(event.body, "utf8") > MAX_SIGNUP_BODY_BYTES * 2) {
    return json(413, { error: "request_too_large" });
  }
  let body: SignupRequestBody;
  try {
    const raw = event.isBase64Encoded && event.body
      ? Buffer.from(event.body, "base64").toString("utf8")
      : event.body ?? "{}";
    if (Buffer.byteLength(raw, "utf8") > MAX_SIGNUP_BODY_BYTES) {
      return json(413, { error: "request_too_large" });
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json(400, { error: "invalid_json" });
    }
    body = parsed as SignupRequestBody;
  } catch {
    return json(400, { error: "invalid_json" });
  }

  try {
    switch (body.action ?? "start") {
      case "start":
        return await startSignup(body);
      case "confirm":
        return await confirmSignup(body);
      case "resend":
        return await resendConfirmation(body);
      case "reset_start":
        return await startPasswordReset(body);
      case "reset_confirm":
        return await confirmPasswordReset(body);
      default:
        return json(400, { error: "invalid_action" });
    }
  } catch (err) {
    console.error("signup: request failed", (err as Error).message);
    return json(500, { error: "signup_failed" });
  }
}
