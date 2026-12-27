import { DAY_MS } from "./japan-time.js";

/** Further ahead the price, the stock and the seller's mind have too much time to change. */
export const PUBLISH_SCHEDULE_MAX_DAYS = 14;

/** When the seller wants an approved listing to go to eBay: null = now. Only a full instant (with its time zone) is taken. */
export function parsePublishAt(value: unknown, now: Date): { ok: true; at: Date | null } | { ok: false; message: string } {
  if (value === undefined || value === null) return { ok: true, at: null };
  const at = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value) ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return { ok: false, message: "出す日時が正しくありません。選び直してください。" };
  if (at <= now) return { ok: false, message: "もう過ぎた日時です。これからの日時を選んでください。" };
  if (at.getTime() - now.getTime() > PUBLISH_SCHEDULE_MAX_DAYS * DAY_MS) return { ok: false, message: `予約できるのは${PUBLISH_SCHEDULE_MAX_DAYS}日先までです。` };
  return { ok: true, at };
}
