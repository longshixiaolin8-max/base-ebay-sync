import { quotaErrorKind } from "./api-quota.js";
import { loginRefused } from "./login-refused.js";

/**
 * Whether every further request would fail the same way: signed out, refused, or no calls left.
 * Anything else may be about the one thing asked for.
 */
export function failsForAll(err: unknown): boolean {
  const { status, message } = (err ?? {}) as { status?: unknown; message?: unknown };
  const text = typeof message === "string" ? message : "";
  return status === 401 || status === 403 || status === 429 || quotaErrorKind(text) !== null || loginRefused(text) || /アクセストークン|access.?token|invalid_token|access_denied/i.test(text);
}
