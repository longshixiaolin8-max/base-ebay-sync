import { apiErrorText } from "./api-error-text";

/** Where the automatic save of the listing form stands. */
export type Autosave =
  | { state: "waiting" }
  | { state: "saved" }
  /** `again`: trying once more by itself can help (no connection, a server fault), so the form does. */
  | { state: "failed"; reason: string; again: boolean };

/** An answer below 500 is a decision (too many drafts, already listed): asking again gets the same one. */
export function againCanHelp(err: unknown): boolean {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  return typeof status !== "number" || status >= 500 || status === 408 || status === 429;
}

export function autosaveFailure(err: unknown): Autosave {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  const again = againCanHelp(err);
  if (!again) return { state: "failed", reason: apiErrorText(err), again };
  // Nothing for the seller to do here, so not the usual "try again".
  return { state: "failed", reason: typeof status === "number" ? "サーバーが混み合っています。" : "通信できませんでした。", again };
}

export function autosaveText(a: Autosave): string {
  if (a.state === "waiting") return "保存しています…";
  if (a.state === "saved") return "ここまでの内容を保存しました。";
  return `まだ保存できていません。${a.reason}${a.again ? "自動でやり直すので、この画面を開いたままにしてください。" : ""}`;
}
