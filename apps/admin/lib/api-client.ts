"use client";

import { INTERNAL_ERROR_MESSAGE, OFFLINE_MESSAGE } from "./api-error-text";
import { isConnectionLost } from "./return-to";
import { getApiBaseUrl, getCurrentSession } from "./supabase-client";

export { apiErrorText, INTERNAL_ERROR_MESSAGE } from "./api-error-text";

/** An approval stopped because the English was written again after this screen showed it. */
export const isDraftChanged = (err: unknown): boolean => err instanceof ApiError && err.status === 409 && err.message.includes('"draft_changed"');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * サーバーの想定外エラー（handler の catch-all: {error:"internal_error"}）は
 * SQL文などの内部情報を含むため、画面にはそのまま出さず分かりやすい文に置き換える。
 * それ以外（4xx や意味のある 503 など）は各画面が内容を使うので変えない。
 */
export function toApiError(status: number, body: string, statusText = ""): ApiError {
  if (status >= 500) {
    try {
      const parsed = JSON.parse(body) as { error?: unknown };
      if (parsed && parsed.error === "internal_error") {
        console.error(`API ${status}:`, body);
        return new ApiError(status, INTERNAL_ERROR_MESSAGE);
      }
    } catch {
      // JSON でない本文はそのまま
    }
  }
  return new ApiError(status, body || statusText);
}

async function authorizedFetch(path: string, init?: RequestInit): Promise<Response> {
  const session = await getCurrentSession().catch((err: unknown) => {
    throw isConnectionLost(err) ? new Error(OFFLINE_MESSAGE) : err;
  });
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new ApiError(401, "");
  }

  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });

  if (!res.ok) {
    throw toApiError(res.status, await res.text(), res.statusText);
  }
  return res;
}

/**
 * Opening a page mounts several parts at once (the menu, the top bar, the access check and
 * the page itself), and some ask for the same thing: the menu and the home page both read
 * each channel's sync state, the menu and the access check both read the billing status.
 * Each request is a server invocation, so an identical GET started while one is in flight,
 * or within SHARE_GET_MS of its answer, gets that answer instead of a new request. Any
 * write (apiPost, apiPatch) forgets every shared answer, so data re-read after a change
 * is always fresh.
 */
export const SHARE_GET_MS = 2_000;
const sharedGets = new Map<string, { at: number | null; promise: Promise<unknown> }>();

export function forgetSharedGets(): void {
  sharedGets.clear();
}

export async function apiGet<T>(path: string): Promise<T> {
  const hit = sharedGets.get(path);
  if (hit && (hit.at === null || Date.now() - hit.at <= SHARE_GET_MS)) return copy((await hit.promise) as T);

  const entry: { at: number | null; promise: Promise<unknown> } = { at: null, promise: Promise.resolve() };
  entry.promise = authorizedFetch(path, { method: "GET" })
    .then((res) => res.json() as Promise<unknown>)
    .then(
      (value) => {
        entry.at = Date.now();
        return value;
      },
      (err: unknown) => {
        // A failure is never shared beyond the callers already waiting on it.
        if (sharedGets.get(path) === entry) sharedGets.delete(path);
        throw err;
      },
    );
  sharedGets.set(path, entry);
  return copy((await entry.promise) as T);
}

/** Each caller gets its own copy, so one part changing its data cannot change another's. */
function copy<T>(value: T): T {
  return typeof structuredClone === "function" ? structuredClone(value) : (JSON.parse(JSON.stringify(value)) as T);
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  forgetSharedGets();
  const res = await authorizedFetch(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
  forgetSharedGets();
  return res.json() as Promise<T>;
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  forgetSharedGets();
  const res = await authorizedFetch(path, { method: "PATCH", body: JSON.stringify(body) });
  forgetSharedGets();
  return res.json() as Promise<T>;
}

export async function apiDelete<T>(path: string): Promise<T> {
  forgetSharedGets();
  const res = await authorizedFetch(path, { method: "DELETE" });
  forgetSharedGets();
  return res.json() as Promise<T>;
}

export async function publicApiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${getApiBaseUrl()}${path}`, { method: "GET" });
  if (!res.ok) {
    throw toApiError(res.status, await res.text(), res.statusText);
  }
  return res.json() as Promise<T>;
}

/** For /signup, the one route with no session to attach -- it's what creates one. */
export async function publicApiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw toApiError(res.status, await res.text(), res.statusText);
  }
  return res.json() as Promise<T>;
}
