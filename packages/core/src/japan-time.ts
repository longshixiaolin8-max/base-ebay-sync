/**
 * Days and months as the shops count them. Every seller is in Japan (BASE is a Japanese service), so
 * "today" and "this month" start at midnight there, which is 15:00 UTC the day before.
 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

const inJapan = (d: Date) => new Date(d.getTime() + JST_OFFSET_MS);

/** Start of the Japan-time calendar day containing `now`, as an instant. */
export function startOfJstDay(now: Date): Date {
  const jst = inJapan(now);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - JST_OFFSET_MS);
}

/** Start of the Japan-time month containing `now`, or of one `months` later (negative: earlier). */
export function startOfJstMonth(now: Date, months = 0): Date {
  const jst = inJapan(now);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() + months, 1) - JST_OFFSET_MS);
}

/** The day in Japan, as 2026-12-27. */
export function jstDate(d: Date): string {
  return inJapan(d).toISOString().slice(0, 10);
}

/** When a day written as 2026-12-27 starts in Japan; null for anything else, a day that does not exist included. */
export function parseJstDate(text: string | undefined): Date | null {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const start = new Date(`${text}T00:00:00+09:00`);
  return !Number.isNaN(start.getTime()) && jstDate(start) === text ? start : null;
}
