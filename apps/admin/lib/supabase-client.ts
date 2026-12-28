"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { isConnectionLost } from "./return-to";

let client: SupabaseClient | undefined;

/**
 * Supabase project URL and anon (public) key are not secrets -- same role
 * NEXT_PUBLIC_COGNITO_USER_POOL_ID/CLIENT_ID played before -- safe as build-time
 * NEXT_PUBLIC_* env vars. Row Level Security on every table (not configured client-side)
 * is what actually keeps the anon key from granting broad access.
 */
export function getSupabaseClient(): SupabaseClient {
  if (client) return client;
  client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  return client;
}

export function getApiBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_BASE_URL ?? "";
}

/** The signed-in user's own email and tenant_id (app_metadata, never user-writable) --
 *  null when there is no active session at all. */
export async function getCurrentUser(): Promise<{ email: string | null; tenantId: string | null } | null> {
  const { data } = await getSupabaseClient().auth.getUser();
  if (!data.user) return null;
  return {
    email: data.user.email ?? null,
    tenantId: (data.user.app_metadata as Record<string, unknown> | null)?.["tenant_id"] as string | null,
  };
}

export async function getCurrentSession(): Promise<Session | null> {
  const { data, error } = await getSupabaseClient().auth.getSession();
  // Not "signed out": the sign-in could not be renewed just now, and still holds.
  if (!data.session && isConnectionLost(error)) throw error;
  return data.session;
}
