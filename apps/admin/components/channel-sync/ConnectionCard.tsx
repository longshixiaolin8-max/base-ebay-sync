import { relativeTime } from "@/lib/format";
import { CHANNEL_META, type DisplayedChannel } from "@/lib/channel-meta";
import { connectionText } from "@/lib/connection-copy";
import { Badge } from "@/components/ui/Badge";
import type { ConnectionDetail } from "./types";

interface ConnectionCardProps {
  channel: DisplayedChannel;
  detail: ConnectionDetail | null;
  loading: boolean;
  onReconnect: () => void;
  /** Why the connection state could not be loaded -- shown instead of "確認中..." forever. */
  loadError?: string | null;
  redirecting?: boolean;
}

export function ConnectionCard({ channel, detail, loading, onReconnect, loadError, redirecting }: ConnectionCardProps) {
  const meta = CHANNEL_META[channel];
  const Icon = meta.icon;
  const now = detail && connectionText(meta.title, detail);

  return (
    <div className="connection-card">
      <div className="connection-card-head">
        <div className="connection-card-title">
          <Icon width={20} height={20} />
          <h3>{meta.title}</h3>
        </div>
        {now && <Badge tone={now.tone}>{now.label}</Badge>}
      </div>

      {loading ? (
        <div className="connection-card-loading">確認中...</div>
      ) : !detail || !now ? (
        <div className="connection-card-loading" role="alert">
          {loadError ?? "つながりの様子を読み込めませんでした。"}
        </div>
      ) : (
        <>
          <p className="connection-card-hint">{now.text}</p>
          {detail.connected && <p className="connection-card-hint">最後に商品をやりとりしたのは: {detail.lastSyncedAt ? relativeTime(detail.lastSyncedAt) : "まだありません"}</p>}
        </>
      )}

      <div className="connection-card-actions">
        <button type="button" className={detail && now?.tone !== "error" && detail.connected ? "secondary" : undefined} onClick={onReconnect} disabled={redirecting || loading}>
          {redirecting ? `${meta.title}へ移動中...` : detail && !detail.connected ? "接続する" : "再接続"}
        </button>
      </div>
    </div>
  );
}
