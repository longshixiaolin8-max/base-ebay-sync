import type { DraftListItem } from "./types";
import { Badge } from "@/components/ui/Badge";
import { japanTimeText } from "@/lib/publish-schedule";
import { EmptyState } from "@/components/Skeleton";

const dateFormatter = new Intl.DateTimeFormat("ja-JP", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

interface DraftListPanelProps {
  drafts: DraftListItem[];
  selectedProductId: string | null;
  onSelect: (productId: string) => void;
}

export function DraftListPanel({ drafts, selectedProductId, onSelect }: DraftListPanelProps) {
  if (drafts.length === 0) {
    return <EmptyState>条件に合う商品はありません。</EmptyState>;
  }
  return (
    <ul className="draft-list">
      {drafts.map((d) => (
        <li key={d.id}>
          <button type="button" className="draft-list-item" data-active={d.productId === selectedProductId} onClick={() => onSelect(d.productId)}>
            {d.images[0] ? (
              <img src={d.images[0]} alt="" className="draft-list-thumb" />
            ) : (
              <div className="draft-list-thumb draft-list-thumb-empty" aria-hidden="true" />
            )}
            <div className="draft-list-body">
              <div className="draft-list-title">{d.title}</div>
              <div className="draft-list-badges">
                {d.needsHumanReview && <Badge tone="warn">要確認</Badge>}
                {d.publishAt && <Badge tone="info">{japanTimeText(d.publishAt)} に出す予約</Badge>}
                {d.sourceMismatch && <Badge tone="error">BASEの内容が変わりました</Badge>}
              </div>
              {d.categoryLabel && <div className="draft-list-category">{d.categoryLabel}</div>}
              <div className="draft-list-time">{dateFormatter.format(new Date(d.createdAt))}</div>
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
