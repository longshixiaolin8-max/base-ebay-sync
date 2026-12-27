/** What the analysis page (売上・分析) says about its figures. Pure, so it is unit-tested. */

export interface ProfitParts {
  revenueJpy: number;
  costJpy: number;
  feesJpy: number;
  shippingJpy: number;
  profitJpy: number;
}

export interface ProfitRow {
  label: string;
  /** The amount as shown, with its sign. */
  text: string;
  /** Length of its bar, in % of the sales. */
  width: number;
  tone: "total" | "minus" | "profit" | "loss";
  /** What is not in the amount yet. */
  note?: string;
}

const yen = (n: number) => `¥${Math.abs(n).toLocaleString("ja-JP")}`;

/**
 * From the sales down to what is left. The orders' other costs (広告費, 両替, 返金) come as one figure:
 * without it the lines would not add up. A cost nobody entered is said to be missing, never ¥0.
 */
export function profitRows(p: ProfitParts, missing: { cost: number; fees: number }): ProfitRow[] {
  const most = Math.max(1, p.revenueJpy, Math.abs(p.profitJpy), p.costJpy, p.feesJpy, p.shippingJpy);
  const width = (n: number) => Math.min(100, Math.round((Math.abs(n) / most) * 100));
  const taken = (label: string, amount: number, unknown = 0): ProfitRow => ({
    label,
    text: amount === 0 ? (unknown > 0 ? "未入力" : "¥0") : `−${yen(amount)}`,
    width: width(amount),
    tone: "minus",
    ...(unknown > 0 ? { note: `${unknown}件の注文は未入力で、引いていません` } : {}),
  });
  const rows: ProfitRow[] = [
    { label: "売上", text: yen(p.revenueJpy), width: width(p.revenueJpy), tone: "total" },
    taken("仕入れ", p.costJpy, missing.cost),
    taken("手数料", p.feesJpy, missing.fees),
    taken("送料", p.shippingJpy),
  ];
  // Every order's amounts are rounded to a cent on the way: a few yen are not another cost.
  const other = p.revenueJpy - p.costJpy - p.feesJpy - p.shippingJpy - p.profitJpy;
  if (Math.abs(other) > Math.max(50, p.revenueJpy * 0.005)) {
    rows.push({ label: "その他(広告費・両替・返金など)", text: `${other > 0 ? "−" : "+"}${yen(other)}`, width: width(other), tone: "minus" });
  }
  const loss = p.profitJpy < 0;
  rows.push({ label: loss ? "赤字" : "利益", text: `${loss ? "−" : ""}${yen(p.profitJpy)}`, width: width(p.profitJpy), tone: loss ? "loss" : "profit" });
  return rows;
}

/** A figure against last month's; null when there is nothing to compare with. */
export function monthChange(delta: number | null, unit: string): { text: string; tone: "up" | "down" | "same" } | null {
  if (delta === null) return null;
  if (delta === 0) return { text: "先月と同じ", tone: "same" };
  return { text: `先月より ${delta > 0 ? "+" : "−"}${Math.abs(delta)}${unit}`, tone: delta > 0 ? "up" : "down" };
}

/** A point of the sales chart under its line: 12/27, 12/21〜 (a week) or 2026/12. */
export function periodLabel(period: string, granularity: "daily" | "weekly" | "monthly"): string {
  if (granularity === "monthly") return period;
  const [, month, day] = period.split("-").map(Number);
  return `${month}/${day}${granularity === "weekly" ? "〜" : ""}`;
}
