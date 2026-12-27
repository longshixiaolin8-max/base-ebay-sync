const DAY_MS = 24 * 60 * 60 * 1000;

/** The day in Japan as 2026-12-27, `daysAgo` days back: what the server means by a day (decision 167), whatever the device's clock is set to. */
export function japanDate(daysAgo = 0, now = Date.now()): string {
  return new Date(now + 9 * 60 * 60 * 1000 - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

/** 2026-12-05 as 12/5. */
export function shortDate(day: string): string {
  const [, month, date] = day.split("-");
  return `${Number(month)}/${Number(date)}`;
}
