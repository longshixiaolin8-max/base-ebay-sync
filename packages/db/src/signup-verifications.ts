import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { signupVerifications } from "./schema.js";

export interface SignupVerification {
  email: string;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  resendAvailableAt: Date;
}

export async function getSignupVerification(db: Database, email: string): Promise<SignupVerification | undefined> {
  const [row] = await db
    .select({
      email: signupVerifications.email,
      codeHash: signupVerifications.codeHash,
      expiresAt: signupVerifications.expiresAt,
      attempts: signupVerifications.attempts,
      resendAvailableAt: signupVerifications.resendAvailableAt,
    })
    .from(signupVerifications)
    .where(eq(signupVerifications.email, email))
    .limit(1);
  return row;
}

export async function upsertSignupVerification(
  db: Database,
  input: { email: string; codeHash: string; expiresAt: Date; resendAvailableAt: Date },
): Promise<void> {
  const now = new Date();
  await db
    .insert(signupVerifications)
    .values({
      ...input,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: signupVerifications.email,
      set: {
        codeHash: input.codeHash,
        expiresAt: input.expiresAt,
        resendAvailableAt: input.resendAvailableAt,
        attempts: 0,
        updatedAt: now,
      },
    });
}

/**
 * Counts one guess before it is compared, so guesses sent all at once cannot all be looked at
 * before the first is counted. How many came before it, or null when none is left.
 */
export async function takeCodeGuess(db: Database, email: string, maxAttempts: number): Promise<number | null> {
  const [row] = await db
    .update(signupVerifications)
    .set({ attempts: sql`${signupVerifications.attempts} + 1`, updatedAt: new Date() })
    .where(and(eq(signupVerifications.email, email), lt(signupVerifications.attempts, maxAttempts)))
    .returning({ attempts: signupVerifications.attempts });
  return row ? row.attempts - 1 : null;
}

/**
 * Atomic claim: only one concurrent confirmation can consume a valid challenge. A failed
 * code never deletes anything. The guess itself was let through by takeCodeGuess.
 */
export async function claimSignupVerification(
  db: Database,
  input: { email: string; codeHash: string; now?: Date },
): Promise<boolean> {
  const now = input.now ?? new Date();
  const rows = await db
    .delete(signupVerifications)
    .where(
      and(
        eq(signupVerifications.email, input.email),
        eq(signupVerifications.codeHash, input.codeHash),
        gt(signupVerifications.expiresAt, now),
      ),
    )
    .returning({ email: signupVerifications.email });
  return rows.length === 1;
}

export async function deleteExpiredSignupVerifications(
  db: Database,
  before = new Date(),
): Promise<void> {
  await db.delete(signupVerifications).where(lt(signupVerifications.expiresAt, before));
}

export async function deleteSignupVerification(db: Database, email: string): Promise<void> {
  await db.delete(signupVerifications).where(eq(signupVerifications.email, email));
}

/**
 * Looks up a Supabase Auth account by email, straight from `auth.users` (supabase-js has
 * no admin "get user by email", and paging listUsers grows with the user count). Used by
 * the app-owned password reset, which has to know whether to send a code and whose
 * password to set. Returns undefined for no account, a deleted one or an SSO-only one.
 */
export async function findAuthUserIdByEmail(db: Database, email: string): Promise<string | undefined> {
  const [row] = await db.execute<{ id: string }>(sql`
    select id::text as id
    from auth.users
    where lower(email) = lower(${email})
      and deleted_at is null
      and coalesce(is_sso_user, false) = false
    limit 1
  `);
  return row?.id;
}
