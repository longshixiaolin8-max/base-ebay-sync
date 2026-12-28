import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireEnv } from "./env.js";

let cachedClient: SupabaseClient | undefined;

/** Service-role Supabase client -- full admin access (token verification, user
 *  management). Never expose this client or its key to the browser; it only ever runs
 *  server-side (a Vercel serverless function, same trust boundary the old Lambda had). */
export function supabaseAdmin(): SupabaseClient {
  if (cachedClient) return cachedClient;
  cachedClient = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });
  return cachedClient;
}

export interface VerifiedIdentity {
  userId: string;
  email: string;
  /** Supabase's equivalent of Cognito's custom:tenant_id claim, read from
   *  app_metadata (never user-writable -- only createTenantUser below sets it). */
  tenantId: string | undefined;
}

/**
 * Why a caller is turned away. "sign_in": no sign-in, one that ended, or a password without the
 * code of an account that has one. "unavailable": Supabase could not be asked, which says nothing
 * about the sign-in.
 */
export class CallerRefusedError extends Error {
  constructor(
    readonly refusal: "sign_in" | "unavailable",
    message: string,
  ) {
    super(message);
    this.name = "CallerRefusedError";
  }
}

/** "aal2" once the code was given too; a token without the claim is password only
 *  (https://supabase.com/docs/guides/auth/auth-mfa). Read only from a token Supabase accepted. */
function assuranceLevel(token: string): string {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { aal?: unknown } | null;
    return typeof claims?.aal === "string" ? claims.aal : "aal1";
  } catch {
    return "aal1";
  }
}

/**
 * Verifies a bearer access token against Supabase's own auth server -- this replaces
 * what API Gateway's HttpJwtAuthorizer used to do upstream of every Lambda invocation.
 * It's a network round-trip per call rather than a local JWT/JWKS check, which costs a
 * little latency but needs no key material of its own to manage.
 *
 * The code of the second step is checked here as well as on the screens: a password alone is
 * enough to get a token from Supabase and call this API without any screen (decision 240).
 */
export async function verifyBearerToken(authHeader: string | undefined): Promise<VerifiedIdentity> {
  if (!authHeader?.startsWith("Bearer ")) {
    throw new CallerRefusedError("sign_in", "Missing or malformed Authorization header");
  }
  const token = authHeader.slice("Bearer ".length);
  const { data, error } = await supabaseAdmin().auth.getUser(token);
  if (error?.name === "AuthRetryableFetchError") throw new CallerRefusedError("unavailable", `Supabase Auth did not answer: ${error.message}`);
  if (error || !data.user) {
    throw new CallerRefusedError("sign_in", `Invalid or expired access token${error ? `: ${error.message}` : ""}`);
  }
  if (data.user.factors?.some((f) => f.status === "verified") && assuranceLevel(token) !== "aal2") {
    throw new CallerRefusedError("sign_in", "The second step was not completed");
  }
  return {
    userId: data.user.id,
    email: data.user.email ?? "",
    tenantId: (data.user.app_metadata as Record<string, unknown> | null)?.["tenant_id"] as string | undefined,
  };
}

/** Thrown by createTenantUser when the email is already registered -- callers map this to
 *  a 409 the same way Cognito's UsernameExistsException used to. */
export class UserAlreadyExistsError extends Error {
  constructor(email: string) {
    super(`A user with email ${email} already exists`);
    this.name = "UserAlreadyExistsError";
  }
}

/**
 * Creates a new admin-dashboard account, replacing Cognito's AdminCreateUser +
 * AdminSetUserPassword -- the password is set as the user's real, permanent password
 * immediately (the signup flow's own OTP step already verified the email, so there's no
 * separate "temporary password, forced change on first login" ceremony to replicate).
 */
export async function createTenantUser(email: string, password: string, tenantId: string): Promise<{ userId: string }> {
  const { data, error } = await supabaseAdmin().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { tenant_id: tenantId },
  });
  if (error) {
    // Supabase's admin createUser signals a duplicate email via error.code "email_exists"
    // on current GoTrue versions; the message-substring check is a defensive fallback for
    // older/alternate wording rather than the primary signal.
    if (error.code === "email_exists" || /already (?:been )?registered|already exists/i.test(error.message)) {
      throw new UserAlreadyExistsError(email);
    }
    throw new Error(`Failed to create Supabase user: ${error.message}`);
  }
  if (!data.user) {
    throw new Error("Failed to create Supabase user: no user returned");
  }
  return { userId: data.user.id };
}

/** Replaces Cognito's AdminDeleteUserCommand rollback path (signup compensation, and
 *  admin-api's ops cleanup of an abandoned pending tenant). Tolerates a user that's
 *  already gone, the same "safe to finish" pattern the old AWS SDK calls followed. */
export async function deleteTenantUser(userId: string): Promise<void> {
  const { error } = await supabaseAdmin().auth.admin.deleteUser(userId);
  if (error && error.status !== 404) {
    throw new Error(`Failed to delete Supabase user: ${error.message}`);
  }
}

/**
 * Sets a user's password through the service-role admin API -- the last step of the
 * app-owned password reset (services/lambdas/signup), after the emailed code proved the
 * caller owns the address. Supabase's own recovery email can't be used for that: its
 * template can't be edited without custom SMTP, and its built-in sender only delivers to
 * the project's team members, never to customers.
 */
export async function setUserPassword(userId: string, password: string): Promise<void> {
  const { error } = await supabaseAdmin().auth.admin.updateUserById(userId, { password });
  if (error) {
    throw new Error(`Failed to set Supabase user password: ${error.message}`);
  }
}
