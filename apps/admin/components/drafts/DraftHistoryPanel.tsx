import type { AuditLogEntry } from "@ai-ec/core";
import { auditActorText, auditEntryText } from "@/lib/audit-action-copy";
import { EmptyState } from "@/components/Skeleton";

const dateFormatter = new Intl.DateTimeFormat("ja-JP", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Real history, not a placeholder timeline: GET /admin/audit-log already records every one
 *  of these actions -- this just filters that same log to the entries relevant to the
 *  currently-selected product/draft (recordAuditLog logs some actions against entityType
 *  "product" and others against "ai_listing_draft", so both ids are checked). */
export function DraftHistoryPanel({ entries, productId, draftId }: { entries: AuditLogEntry[] | null; productId: string; draftId: string }) {
  if (entries === null) return <EmptyState>履歴を読み込めませんでした。</EmptyState>;
  const relevant = entries
    .filter(
      (e) =>
        (e.entityType === "product" && e.entityId === productId) || (e.entityType === "ai_listing_draft" && e.entityId === draftId),
    )
    .slice(0, 10);

  if (relevant.length === 0) {
    return <EmptyState>まだ履歴がありません。</EmptyState>;
  }

  return (
    <ul className="draft-history">
      {relevant.map((e) => (
        <li key={e.id} className="draft-history-item">
          <span className="draft-history-text">{auditEntryText(e)}</span>
          <span className="draft-history-time">{dateFormatter.format(new Date(e.createdAt))}</span>
          <span className="draft-history-actor">{auditActorText(e.actor)}</span>
        </li>
      ))}
    </ul>
  );
}
