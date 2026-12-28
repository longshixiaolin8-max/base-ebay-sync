"use client";

import { INTERNAL_ERROR_MESSAGE, MAYBE_DONE_MESSAGE, OFFLINE_MESSAGE } from "./api-error-text";
import { CONNECTION_ERROR, isConnectionLost } from "./return-to";
import { getApiBaseUrl, getCurrentSession } from "./supabase-client";
import { TimedOut, within } from "./within";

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

/** Waiting longer than this for something to show helps nobody. */
export const READ_WAIT_MS = 60_000;
/** Longer: sending an item with its photos to BASE and eBay takes a while, and stopping half way is worse. */
export const WRITE_WAIT_MS = 120_000;

/** The connection failed. The message is ready to be shown. */
export class ConnectionError extends Error {
  readonly name = CONNECTION_ERROR;
}

/** One request and its whole answer. A lost connection says which it was: nothing read, or a change that may be done. */
async function answer<T>(url: string, init: RequestInit & { method: string }, signedIn: boolean): Promise<T> {
  const reads = init.method === "GET";
  let sent = false;
  try {
    return await within(reads ? READ_WAIT_MS : WRITE_WAIT_MS, async (signal) => {
      let headers: Record<string, string> = reads && !signedIn ? {} : { "Content-Type": "application/json" };
      if (signedIn) {
        const accessToken = (await getCurrentSession())?.access_token;
        if (!accessToken) throw new ApiError(401, "");
        headers = { Authorization: `Bearer ${accessToken}`, ...headers };
      }
      if (signal.aborted) throw new TimedOut(); // given up while the sign-in was renewed: nothing may be sent any more
      sent = typeof navigator === "undefined" || navigator.onLine !== false;
      const res = await fetch(url, { ...init, headers, signal });
      if (!res.ok) throw toApiError(res.status, await res.text(), res.statusText);
      return (await res.json()) as T;
    });
  } catch (err) {
    if (!(err instanceof TimedOut) && !isConnectionLost(err)) throw err;
    throw new ConnectionError(sent && !reads ? MAYBE_DONE_MESSAGE : OFFLINE_MESSAGE);
  }
}

const authorized = <T>(path: string, init: RequestInit & { method: string }) => answer<T>(`${getApiBaseUrl()}${path}`, init, true);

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
  entry.promise = authorized<unknown>(path, { method: "GET" }).then(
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

async function write<T>(path: string, init: RequestInit & { method: string }): Promise<T> {
  forgetSharedGets();
  try {
    return await authorized<T>(path, init);
  } finally {
    forgetSharedGets(); // also after a failure: the change may be done all the same
  }
}

export const apiPost = <T>(path: string, body?: unknown): Promise<T> => write<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
export const apiPatch = <T>(path: string, body: unknown): Promise<T> => write<T>(path, { method: "PATCH", body: JSON.stringify(body) });
export const apiDelete = <T>(path: string): Promise<T> => write<T>(path, { method: "DELETE" });

export const publicApiGet = <T>(path: string): Promise<T> => answer<T>(`${getApiBaseUrl()}${path}`, { method: "GET" }, false);

/** For /signup, the one route with no session to attach -- it's what creates one. */
export const publicApiPost = <T>(path: string, body: unknown): Promise<T> =>
  answer<T>(`${getApiBaseUrl()}${path}`, { method: "POST", body: JSON.stringify(body) }, false);
