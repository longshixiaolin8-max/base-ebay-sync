/** Browser-only analytics. No extra API, database writes, AI or background jobs. */
export interface RevenuePoint {
  period: string;
  totalRevenueJpy: number;
  baseRevenueJpy: number;
  ebayRevenueJpy: number;
}

export interface RevenueForecast {
  observedDays: number;
  observedSalesDays: number;
  expectedNext7DaysJpy: number;
  historicalWeeklyLowJpy: number;
  historicalWeeklyHighJpy: number;
}

function validMoney(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 0;
}

/** Forecast from the latest 2-4 complete seven-day blocks of a daily series
 * without today (withoutToday): the day is not over. Zero-sale days count. Historical range is not a
 * confidence interval. Do not extrapolate sparse or malformed observations. */
export function forecastWeeklyRevenue(points: readonly RevenuePoint[]): RevenueForecast | null {
  if (points.length < 14 || points.length > 90) return null;
  const days = Math.min(28, Math.floor(points.length / 7) * 7);
  const recent = points.slice(-days);
  let previous = -Infinity;
  let observedSalesDays = 0;
  const blocks: number[] = [];
  for (let i = 0; i < recent.length; i++) {
    const p = recent[i]!;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.period) || !validMoney(p.totalRevenueJpy)) return null;
    const date = Date.parse(p.period + "T00:00:00Z");
    if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== p.period ||
        (i > 0 && date - previous !== 86_400_000)) return null;
    previous = date;
    if (p.totalRevenueJpy > 0) observedSalesDays++;
    const block = Math.floor(i / 7);
    const value = (blocks[block] ?? 0) + p.totalRevenueJpy;
    if (!Number.isSafeInteger(value)) return null;
    blocks[block] = value;
  }
  if (observedSalesDays < 3 || blocks.filter((v) => v > 0).length < 2) return null;
  const total = blocks.reduce((sum, v) => sum + v, 0);
  if (!Number.isSafeInteger(total)) return null;
  return {
    observedDays: days,
    observedSalesDays,
    expectedNext7DaysJpy: Math.round(total / blocks.length),
    historicalWeeklyLowJpy: Math.min(...blocks),
    historicalWeeklyHighJpy: Math.max(...blocks),
  };
}

/** The API's daily series ends with today, whose sales are still coming in. */
export const withoutToday = (points: readonly RevenuePoint[]) => points.slice(0, -1);

/** Export only the already loaded chart series; never request additional
 * records. Protect text cells against spreadsheet formula injection. */
function csvCell(value: string | number): string {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("invalid revenue");
    return String(value);
  }
  // Strip leading whitespace/control characters for detection only; preserve
  // the original cell contents. Avoid a control-character regex (ESLint).
  let start = 0;
  while (start < value.length) {
    const c = value.charCodeAt(start);
    if (c > 31 && c !== 127 && !/\s/.test(value.charAt(start))) break;
    start++;
  }
  const dangerous = /^[=+\-@]/.test(value.slice(start)) || /^[\t\r\n]/.test(value);
  const safe = dangerous ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function revenueTrendCsv(points: readonly RevenuePoint[]): string {
  if (points.length > 90) throw new Error("too many revenue buckets");
  const rows = [
    ["期間（日本時間）", "合計売上（円）", "BASE売上（円）", "eBay売上（円）"],
    ...points.map((p) => [p.period, p.totalRevenueJpy, p.baseRevenueJpy, p.ebayRevenueJpy]),
  ];
  return "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
