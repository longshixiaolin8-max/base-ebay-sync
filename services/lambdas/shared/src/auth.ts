import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireEnv } from "./env.js";

let cachedClient: SupabaseClient | undefined;

/** Service-role Supabase client -- full admin access (token verification, user
 *  management). Never expose this client or its key to the browser; it only ever runs
 *  server-side (a Vercel serverless function, same trust boundary the old Lambda had). */
function supabaseAdmin(): SupabaseClient {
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
 * Verifies a bearer access token -- what API Gateway's HttpJwtAuthorizer used to do
 * upstream of every Lambda invocation.
 *
 * Checked locally against the project's published signing keys (supabase-js getClaims:
 * signature + expiry; the key set is fetched once and cached). This used to be a round trip
 * to Supabase Auth on every API call (measured 9-340ms in production, Dec 2026), and a page
 * makes several. A token signed with a shared secret (legacy HS256) still falls back to
 * asking the auth server. Trade-off: a signed-out session's access token keeps working until
 * it expires (at most an hour) -- billing/tenant status is still read from the database on
 * every request.
 */
export async function verifyBearerToken(authHeader: string | undefined): Promise<VerifiedIdentity> {
  if (!authHeader?.startsWith("Bearer ")) {
    throw new Error("Missing or malformed Authorization header");
  }
  const token = authHeader.slice("Bearer ".length);
  const { data, error } = await supabaseAdmin().auth.getClaims(token);
  if (error || !data?.claims) {
    throw new Error(`Invalid or expired access token${error ? `: ${error.message}` : ""}`);
  }
  const claims = data.claims as { sub?: unknown; role?: unknown; email?: unknown; app_metadata?: unknown };
  // Only a signed-in user's token -- never an anon/service-role key that happens to verify.
  if (claims.role !== "authenticated" || typeof claims.sub !== "string" || claims.sub === "") {
    throw new Error("Invalid or expired access token: not a user session");
  }
  const appMetadata = (claims.app_metadata ?? null) as Record<string, unknown> | null;
  const tenantId = appMetadata?.["tenant_id"];
  return {
    userId: claims.sub,
    email: typeof claims.email === "string" ? claims.email : "",
    tenantId: typeof tenantId === "string" ? tenantId : undefined,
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
