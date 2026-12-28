import type { AuditLogEntry } from "@ai-ec/core";
import { auditActorText, auditEntryText } from "@/lib/audit-action-copy";
import { EmptyState } from "@/components/Skeleton";

const dateFormatter = new Intl.DateTimeFormat("ja-JP", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** What was done to one product and its English (GET /admin/audit-log?product=...). */
export function DraftHistoryPanel({ entries }: { entries: AuditLogEntry[] | null }) {
  if (entries === null) return <EmptyState>履歴を読み込めませんでした。</EmptyState>;
  if (entries.length === 0) return <EmptyState>まだ履歴がありません。</EmptyState>;

  return (
    <ul className="draft-history">
      {entries.map((e) => (
        <li key={e.id} className="draft-history-item">
          <span className="draft-history-text">{auditEntryText(e)}</span>
          <span className="draft-history-time">{dateFormatter.format(new Date(e.createdAt))}</span>
          <span className="draft-history-actor">{auditActorText(e.actor)}</span>
        </li>
      ))}
    </ul>
  );
}
