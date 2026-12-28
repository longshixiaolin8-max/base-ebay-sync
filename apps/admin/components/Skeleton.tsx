import type { ReactNode } from "react";

export function SkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <div className="skeleton-rows" aria-label="読み込み中" role="status">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="skeleton" />
      ))}
    </div>
  );
}

/** The server did not answer. Never shown as "0件" or "まだありません": the seller would believe there is nothing to do. */
export function LoadFailed({ onRetry, what = "" }: { onRetry: () => void; what?: string }) {
  return (
    <EmptyState>
      <span role="alert">{what}読み込めませんでした。</span>
      <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={onRetry}>
        もう一度読み込む
      </button>
    </EmptyState>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty-state">{children}</div>;
}
