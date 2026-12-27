import { channelStatusView } from "./channel-status";

/** What the 利益と売れ行き page counts and says (decision 148). */
export interface CommerceRow {
  productId: string;
  sku: string;
  title: string;
  images: string[];
  channelStatus: Record<string, string>;
  inventory: { onHand: number; available: number; safetyBuffer: number; sellableByChannel: Record<string, number> } | null;
  costJpy: number | null;
  currentEbayPriceUsdCents: number | null;
  revenueUsdCents: number;
  netProfitUsdCents: number;
  costMissingOrders: number;
  profitMarginBasisPoints: number | null;
  daysUnsold: number | null;
  staleLevel: "fresh" | "stale_30" | "stale_60" | "stale_90";
  snsScript: string | null;
  english?: { title: string; emptyDetails: string[] } | null;
}

export type CommerceTab = "all" | "unsold" | "lowmargin" | "lowstock";

/** 15%: this page's own line, not a setting. */
const LOW_MARGIN_BASIS_POINTS = 1500;

export const COMMERCE_TABS: Array<{ id: CommerceTab; label: string; has: (r: CommerceRow) => boolean }> = [
  { id: "all", label: "すべて", has: () => true },
  { id: "unsold", label: "30日以上売れていない", has: (r) => r.staleLevel !== "fresh" },
  { id: "lowmargin", label: "利益が少ない", has: (r) => r.profitMarginBasisPoints !== null && r.profitMarginBasisPoints < LOW_MARGIN_BASIS_POINTS },
  { id: "lowstock", label: "売り切れ・残りわずか", has: (r) => r.inventory !== null && r.inventory.available <= r.inventory.safetyBuffer },
];

/** The unsold ones with the longest first, so the top of the list is where to start. */
export function commerceTabRows(rows: CommerceRow[], tab: CommerceTab): CommerceRow[] {
  const own = rows.filter(COMMERCE_TABS.find((t) => t.id === tab)!.has);
  return tab === "unsold" ? own.sort((a, b) => (b.daysUnsold ?? 0) - (a.daysUnsold ?? 0)) : own;
}

export function centsToYen(cents: number, usdPerJpy: number): number {
  return Math.round(cents / 100 / usdPerJpy);
}

export function yenText(yen: number): string {
  return `${yen < 0 ? "-" : ""}¥${Math.abs(yen).toLocaleString("ja-JP")}`;
}

export function marginText(basisPoints: number | null): string {
  return basisPoints === null ? "—" : `${(basisPoints / 100).toFixed(1)}%`;
}

/** What the stock cost to buy. Products without a cost are left out and counted, never taken as free. */
export function stockCost(rows: CommerceRow[]): { yen: number; missing: number } {
  let yen = 0;
  let missing = 0;
  for (const r of rows) {
    if (r.costJpy === null) missing += 1;
    else yen += r.costJpy * Math.max(0, r.inventory?.onHand ?? 0);
  }
  return { yen, missing };
}

export function overallMargin(rows: CommerceRow[]): number | null {
  const revenue = rows.reduce((sum, r) => sum + r.revenueUsdCents, 0);
  return revenue > 0 ? Math.round((rows.reduce((sum, r) => sum + r.netProfitUsdCents, 0) / revenue) * 10_000) : null;
}

/** After a product's profit, when some of its orders have no purchase cost. */
export function costMissingText(row: CommerceRow): string | null {
  return row.costMissingOrders > 0 ? `${row.costMissingOrders}件は仕入れ値が未入力で、引いていません` : null;
}

/** Where the product is on one site, for the CSV. */
function listedText(channel: string, status: string | undefined): string {
  return status === undefined ? "なし" : channelStatusView({ channel, status }).label;
}

function csvCell(value: string | number): string {
  // A cell starting with one of these would run as a formula when the file is opened.
  const s = typeof value === "string" && /^[=+\-@\t]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function commerceCsv(rows: CommerceRow[], usdPerJpy: number): string {
  const lines = rows.map((r) => [
    r.sku,
    r.title,
    listedText("base", r.channelStatus.base),
    listedText("ebay", r.channelStatus.ebay),
    r.inventory?.onHand ?? "",
    centsToYen(r.revenueUsdCents, usdPerJpy),
    centsToYen(r.netProfitUsdCents, usdPerJpy),
    r.profitMarginBasisPoints === null ? "" : r.profitMarginBasisPoints / 100,
    r.daysUnsold ?? "",
    r.costMissingOrders,
  ]);
  return [["商品番号", "商品名", "BASE", "eBay", "在庫", "売上(円)", "利益(円)", "利益率(%)", "売れていない日数", "仕入れ値が未入力の注文数"], ...lines].map((l) => l.map(csvCell).join(",")).join("\n");
}
