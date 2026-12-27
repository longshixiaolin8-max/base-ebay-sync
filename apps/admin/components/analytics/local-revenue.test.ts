import { describe, expect, it } from "vitest";
import { forecastWeeklyRevenue, revenueTrendCsv, withoutToday, type RevenuePoint } from "./local-revenue";

function series(values: number[]): RevenuePoint[] {
  return values.map((value, i) => ({
    period: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10),
    totalRevenueJpy: value, baseRevenueJpy: value, ebayRevenueJpy: 0,
  }));
}

describe("forecastWeeklyRevenue", () => {
  it("averages full seven-day blocks including days with zero sales", () => {
    const r = forecastWeeklyRevenue(series([1000, 0, 1000, 0, 0, 0, 0, 2000, 0, 2000, 0, 0, 0, 0]));
    expect(r).toEqual({ observedDays: 14, observedSalesDays: 4, expectedNext7DaysJpy: 3000, historicalWeeklyLowJpy: 2000, historicalWeeklyHighJpy: 4000 });
  });
  it("is not pulled down by today, which has only begun", () => {
    const upToNow = series([...Array<number>(29).fill(1000), 0]);
    expect(forecastWeeklyRevenue(withoutToday(upToNow))).toMatchObject({ expectedNext7DaysJpy: 7000, historicalWeeklyLowJpy: 7000 });
  });
  it("limits the input to the latest 28 complete daily observations", () => {
    const r = forecastWeeklyRevenue(series([...Array<number>(7).fill(999999), ...Array<number>(28).fill(1000)]));
    expect(r?.observedDays).toBe(28);
    expect(r?.expectedNext7DaysJpy).toBe(7000);
  });
  it("does not forecast missing, empty or sparse history", () => {
    expect(forecastWeeklyRevenue(series(Array<number>(13).fill(100)))).toBeNull();
    expect(forecastWeeklyRevenue(series(Array<number>(28).fill(0)))).toBeNull();
    expect(forecastWeeklyRevenue(series([100, 200, 300, ...Array<number>(11).fill(0)]))).toBeNull();
  });
  it("rejects gaps, duplicates, invalid dates, nonfinite and negative revenue", () => {
    for (const replacement of [{period:"2026-10-01"},{period:"2026-02-30"},{period:"2026-10-20"},{totalRevenueJpy:NaN},{totalRevenueJpy:-1}]) {
      const p = series(Array<number>(14).fill(100));
      p[1] = { ...p[1]!, ...replacement };
      expect(forecastWeeklyRevenue(p)).toBeNull();
    }
  });
});
describe("revenueTrendCsv", () => {
  it("exports the loaded chart data as UTF-8 CSV with a BOM", () => {
    expect(revenueTrendCsv(series([1000, 0]))).toBe('\uFEFF"期間（日本時間）","合計売上（円）","BASE売上（円）","eBay売上（円）"\r\n"2026-10-01",1000,1000,0\r\n"2026-10-02",0,0,0\r\n');
  });
  it("escapes quotes, neutralizes formulas and rejects nonfinite money", () => {
    expect(revenueTrendCsv([{...series([1])[0]!,period:'=HYPERLINK("x")'}])).toContain('"\'=HYPERLINK(""x"")"');
    for (const prefix of [" ", "\u0000", "\t", "\r", "\n", "\u007f"]) {
      expect(revenueTrendCsv([{ ...series([1])[0]!, period: prefix + "=1+1" }])).toContain("\"\u0027" + prefix + "=1+1\"");
    }
    expect(() => revenueTrendCsv([{...series([1])[0]!,totalRevenueJpy:Infinity}])).toThrow();
  });
});
