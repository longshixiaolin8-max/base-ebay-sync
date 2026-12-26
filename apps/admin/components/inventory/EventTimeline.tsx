import { useState } from "react";
import { EmptyState } from "@/components/Skeleton";
import { traceText } from "@/lib/inventory-copy";
import type { SyncTraceEntry } from "./types";

const SOURCE_LABEL: Record<SyncTraceEntry["source"], string> = {
  inventory_event: "在庫",
  audit_log: "操作",
  sync_error: "お知らせ",
};

/**
 * Generic over traceSyncHistory's 3-source union (inventory_event/audit_log/sync_error) --
 * no existing component covered this; the closest precedent (drafts/DraftHistoryPanel.tsx) is
 * narrowly typed to AuditLogEntry[] only. Each entry's real `detail` payload is shown via an
 * inline toggle rather than distinct per-source action buttons/links (注文を確認 etc. in the
 * design image), since a reliable real navigation target isn't available for every source --
 * showing the actual recorded detail is honest or an invented link isn't.
 */
export function EventTimeline({ entries }: { entries: SyncTraceEntry[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  if (entries.length === 0) return <EmptyState>記録がありません。</EmptyState>;

  return (
    <ul className="event-timeline">
      {entries.map((entry, i) => (
        <li key={i} className="event-timeline-item">
          <div className="event-timeline-head">
            <span className={`badge ${entry.source === "sync_error" ? "error" : "neutral"}`}>{SOURCE_LABEL[entry.source]}</span>
            <span className="event-timeline-time">{new Date(entry.occurredAt).toLocaleString("ja-JP")}</span>
          </div>
          <div className="event-timeline-summary">{traceText(entry)}</div>
          {Object.keys(entry.detail ?? {}).length > 0 && (
            <>
              <button type="button" className="ghost event-timeline-toggle" onClick={() => setOpenIndex(openIndex === i ? null : i)}>
                {openIndex === i ? "技術的な記録を閉じる" : "技術的な記録"}
              </button>
              {openIndex === i && <pre className="event-timeline-detail">{JSON.stringify(entry.detail, null, 2)}</pre>}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
