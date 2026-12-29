/**
 * Whether the database refused the values of this one row (SQLSTATE class 22, a value it cannot
 * hold, or 23, a rule of the table). The next row may be fine; anything else (no connection,
 * a timeout, a deadlock) says nothing about the row. Looks through drizzle's wrapping.
 */
export function isRefusedRow(err: unknown): boolean {
  let e = err as { code?: unknown; cause?: unknown } | null | undefined;
  for (let i = 0; e && i < 5; i++) {
    if (typeof e.code === "string" && /^2[23][0-9A-Z]{3}$/.test(e.code)) return true;
    e = e.cause as typeof e;
  }
  return false;
}
