/** The server refuses anything later (core's PUBLISH_SCHEDULE_MAX_DAYS). */
export const PUBLISH_SCHEDULE_MAX_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** An instant as a date-time field holds it, in Japan time whatever the device's clock is set to. */
export function japanDateTimeInput(at: number): string {
  return new Date(at + 9 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

/** What the field holds, as an instant with its time zone; null when it is empty or half filled in. */
export function japanInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const iso = `${value.slice(0, 16)}:00+09:00`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

export function scheduleRange(now: number): { min: string; max: string } {
  return { min: japanDateTimeInput(now + 60_000), max: japanDateTimeInput(now + PUBLISH_SCHEDULE_MAX_DAYS * DAY_MS) };
}

/** Why this time cannot be reserved, before asking the server; null when it can. */
export function scheduleProblem(value: string, now: number): string | null {
  const iso = japanInputToIso(value);
  if (!iso) return "出す日時を選んでください。";
  const at = Date.parse(iso);
  if (at <= now) return "もう過ぎた日時です。これからの日時を選んでください。";
  return at - now > PUBLISH_SCHEDULE_MAX_DAYS * DAY_MS ? `予約できるのは${PUBLISH_SCHEDULE_MAX_DAYS}日先までです。` : null;
}

const format = (timeZone: string) => new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });

export function japanTimeText(iso: string): string {
  return format("Asia/Tokyo").format(new Date(iso));
}

/** The same moment where most eBay.com buyers are: New York's clock, summer time included. */
export function usEastTimeText(iso: string): string {
  return format("America/New_York").format(new Date(iso));
}
