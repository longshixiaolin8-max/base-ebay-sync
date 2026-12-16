"use client";

import { getApiBaseUrl, getCurrentSession } from "./supabase-client";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const INTERNAL_ERROR_MESSAGE =
  "サーバーで一時的な問題が起きました。少し待ってからもう一度お試しください。";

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
  const session = await getCurrentSession();
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new ApiError(401, "Not signed in");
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

export async function apiGet<T>(path: string): Promise<T> {
  const res = await authorizedFetch(path, { method: "GET" });
  return res.json() as Promise<T>;
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  const res = await authorizedFetch(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
  return res.json() as Promise<T>;
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  const res = await authorizedFetch(path, { method: "PATCH", body: JSON.stringify(body) });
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
