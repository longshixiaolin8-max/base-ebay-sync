import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Drawer } from "@/components/ui/Drawer";
import { failedJobText, jobStatusText, jobTypeText } from "@/lib/sync-job-copy";
import type { SyncJobRow } from "./types";

interface JobDetailDrawerProps {
  job: SyncJobRow | null;
  ebayConnected: boolean;
  onClose: () => void;
  onRetry: (id: string) => void;
  retrying: boolean;
}

export function JobDetailDrawer({ job, ebayConnected, onClose, onRetry, retrying }: JobDetailDrawerProps) {
  const now = job && jobStatusText(job, ebayConnected);
  return (
    <Drawer open={job !== null} onClose={onClose} title={job ? jobTypeText(job.type) : ""}>
      {job && now && (
        <div className="job-detail-drawer">
          <dl className="job-detail-rows">
            <div>
              <dt>いまの様子</dt>
              <dd>
                <Badge tone={now.tone}>{now.label}</Badge>
              </dd>
            </div>
            <div>
              <dt>商品</dt>
              <dd>{job.productId && job.productTitle ? <Link href={`/products/detail?id=${job.productId}`}>{job.productTitle}</Link> : "—"}</dd>
            </div>
            <div>
              <dt>頼んだ日時</dt>
              <dd>{new Date(job.createdAt).toLocaleString("ja-JP")}</dd>
            </div>
            <div>
              <dt>最後に動いた日時</dt>
              <dd>{new Date(job.updatedAt).toLocaleString("ja-JP")}</dd>
            </div>
            {job.attempts > 0 && (
              <div>
                <dt>うまくいかなかった回数</dt>
                <dd>{job.attempts}回</dd>
              </div>
            )}
          </dl>
          {job.status === "failed" && (
            <>
              <p className="inventory-detail-hint">{failedJobText(job.type)}</p>
              <div className="connection-card-actions">
                <button type="button" onClick={() => onRetry(job.id)} disabled={retrying}>
                  {retrying ? "送っています..." : "もう一度試す"}
                </button>
                <Link href="/sync-errors">同期エラーを見る</Link>
              </div>
            </>
          )}
          <details className="order-costs">
            <summary>問い合わせのときに使う情報</summary>
            <pre className="job-detail-payload">{JSON.stringify({ type: job.type, key: job.idempotencyKey, payload: job.payload }, null, 2)}</pre>
          </details>
        </div>
      )}
    </Drawer>
  );
}
