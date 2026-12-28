import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { OFFLINE_MESSAGE } from "./api-error-text";
import { isConnectionLost } from "./return-to";
import { supabaseErrorMessage } from "./supabase-error-copy";

const FAILED = "パスワードを変えられませんでした。少し待ってから、もう一度お試しください。";

/** Keeps its sign-in to itself: it checks the present password without touching the seller's own. */
const checker = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "password-check" },
  });

const said = (err: unknown) => new Error(isConnectionLost(err) ? OFFLINE_MESSAGE : supabaseErrorMessage(err, FAILED));

/**
 * Supabase changes the password of whoever is signed in without asking for the present one, so it
 * is tried first. Trying it on the page's own client put a password-only sign-in in place of the
 * one with the code: the change was then refused and the seller had to sign in again (decision 240).
 */
export async function changePassword(own: SupabaseClient, present: string, next: string, check: SupabaseClient = checker()): Promise<void> {
  const { data, error } = await own.auth.getUser();
  if (error || !data.user?.email) throw said(error);
  const { error: refused } = await check.auth.signInWithPassword({ email: data.user.email, password: present });
  if (refused) {
    // The code can be missing from the answer; a refused password is always a 400.
    const wrong = refused.code ? refused.code === "invalid_credentials" : refused.status === 400;
    throw wrong ? new Error("現在のパスワードが正しくありません。") : said(refused);
  }
  // The trial sign-in is not left open; the change does not depend on it.
  await check.auth.signOut({ scope: "local" }).catch(() => undefined);
  const { error: failed } = await own.auth.updateUser({ password: next });
  if (failed) throw said(failed);
}
