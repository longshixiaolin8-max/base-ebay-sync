import { AUDIT_ACTION_LABEL } from "./audit-action-copy";
import { ERROR_CODE_LABEL } from "./sync-error-copy";

/** 在庫の監視: the words for GET /admin/products/list's per-row `diffStatus.code`. */
export const DIFF_STATUS_LABEL: Record<string, string> = {
  normal: "合っています",
  attention: "数の食い違い",
  possible_double_sale: "売り越しの疑い",
  sold_out: "売り切れ",
};

export const DIFF_STATUS_TONE: Record<string, "ok" | "warn" | "error" | "neutral"> = {
  normal: "ok",
  attention: "warn",
  possible_double_sale: "error",
  sold_out: "neutral",
};

/** `diff`: what the site shows minus what it should. */
export function diffLabel(code: string, diff: number | null): string {
  if (code !== "attention" || !diff) return "—";
  return diff > 0 ? `${diff} 個多い` : `${-diff} 個少ない`;
}

const SITE: Record<string, string> = { base: "BASE", ebay: "eBay" };
const SKIPPED: Record<string, string> = {
  covered_by_stock_report: "BASE の在庫数にもう入っているため、引いていません",
  out_of_order: "古い知らせのため、使っていません",
};

export interface TraceEntry {
  source: "inventory_event" | "audit_log" | "sync_error";
  summary: string;
  detail?: Record<string, unknown> | null;
}

/** One line of a product's stock history. What has no words yet keeps the recorded text. */
export function traceText(entry: TraceEntry): string {
  const d = entry.detail ?? {};
  if (entry.source === "inventory_event") {
    const site = SITE[String(d.channel)] ?? String(d.channel ?? "");
    const what =
      d.eventType === "sale"
        ? `${site} で ${Number(d.quantityDelta ?? 0)} 個売れました`
        : d.eventType === "base_stock_report" && d.externalEventId === "seller-stock-edit"
          ? `在庫を ${String(d.absoluteQuantity)} 個に変えました`
          : d.eventType === "base_stock_report"
            ? `${site} の在庫は ${String(d.absoluteQuantity)} 個でした`
            : null;
    if (!what) return entry.summary;
    return d.applied === false ? `${what}(${SKIPPED[String(d.skippedReason)] ?? "在庫には入れていません"})` : what;
  }
  if (entry.source === "audit_log") {
    // "<actor>: <action>": an actor may itself hold ": ".
    return AUDIT_ACTION_LABEL[entry.summary.slice(entry.summary.lastIndexOf(": ") + 2)] ?? entry.summary;
  }
  const code = Object.keys(ERROR_CODE_LABEL).find((c) => entry.summary.split(": ")[0]!.endsWith(` ${c}`));
  return code ? ERROR_CODE_LABEL[code]!.title : entry.summary;
}
