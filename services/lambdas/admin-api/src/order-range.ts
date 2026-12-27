import { DAY_MS, jstDate, parseJstDate, startOfJstDay } from "@ai-ec/core";

/** The charts are one bar a day and worked out from every order in them: no more days than this. */
export const MAX_CHART_DAYS = 90;

export interface OrderRange {
  /** The days the charts show: from the start of the first to the end of the last. */
  start: Date;
  end: Date;
  days: number;
  /** The first and last of them, as 2026-12-27. */
  from: string;
  to: string;
  /** Where the period asked for starts, when that is earlier than the charts do. */
  askedFrom: Date | null;
}

/**
 * The days chosen on the 注文 page, in Japan. Days still to come are left out, a day not given is
 * today or 30 days back, and of a longer period the last MAX_CHART_DAYS are taken.
 */
export function orderRange(query: { from?: string; to?: string; days?: string }, now: Date): OrderRange {
  const today = startOfJstDay(now);
  const back = (from: Date, days: number) => new Date(from.getTime() - days * DAY_MS);
  const to = parseJstDate(query.to) ?? today;
  const last = to < today ? to : today;
  const asked = parseJstDate(query.from) ?? back(last, Math.min(MAX_CHART_DAYS, Math.max(1, Math.trunc(Number(query.days)) || 30)) - 1);
  const wanted = asked < last ? asked : last;
  const earliest = back(last, MAX_CHART_DAYS - 1);
  const start = wanted > earliest ? wanted : earliest;
  const end = new Date(last.getTime() + DAY_MS);
  return {
    start,
    end,
    days: Math.round((end.getTime() - start.getTime()) / DAY_MS),
    from: jstDate(start),
    to: jstDate(last),
    askedFrom: wanted < start ? wanted : null,
  };
}
