/** A number that is not one of this shop's: another shop's, a deleted one, or a mistyped one. */
export class NotFoundError extends Error {
  constructor(
    readonly kind: "product" | "order",
    id: string,
  ) {
    super(`${kind} ${id} not found for this tenant`);
    this.name = "NotFoundError";
  }
}

/** Postgres 22P02 for an id that is no uuid at all (a cut-off link), however deep it is wrapped. */
export function isMalformedId(err: unknown): boolean {
  let e = err as { code?: string; message?: string; cause?: unknown } | undefined;
  for (let depth = 0; e && depth < 4; depth++) {
    if (e.code === "22P02" && /for type uuid/.test(e.message ?? "")) return true;
    e = e.cause as typeof e;
  }
  return false;
}
