import { useState } from "react";
import { ChevronIcon } from "@/components/icons";
import { EmptyState, SkeletonRows } from "@/components/Skeleton";
import { Badge } from "@/components/ui/Badge";
import { Tabs } from "@/components/ui/Tabs";
import { relativeTime } from "@/lib/format";
import { jobChannel, jobStatusText, jobTypeText } from "@/lib/sync-job-copy";
import type { SyncJobCounts, SyncJobRow } from "./types";

const SITE: Record<string, string> = { base: "BASE", ebay: "eBay" };
const PAGE = 20;

interface JobListProps {
  /** The newest 200 of each status. */
  jobs: SyncJobRow[];
  counts: SyncJobCounts | null;
  loading: boolean;
  ebayConnected: boolean;
  onRetryAll: (ids: string[]) => void;
  retrying: boolean;
  onOpen: (job: SyncJobRow) => void;
}

/** What this service sent, newest first: one line each, the same on a phone and a computer. */
export function JobList({ jobs, counts, loading, ebayConnected, onRetryAll, retrying, onOpen }: JobListProps) {
  const [status, setStatus] = useState<"all" | "failed" | "pending">("all");
  const [shown, setShown] = useState(PAGE);
  const of = (s: string) => jobs.filter((j) => s === "all" || j.status === s);
  const failed = of("failed");
  const visible = of(status);
  const count = (s: "all" | "failed" | "pending") => (counts?.[s] ?? 0).toLocaleString("ja-JP");
  const older = (counts?.[status] ?? 0) - visible.length;

  return (
    <section>
      <h2 className="job-list-title">送った作業の記録</h2>
      <Tabs
        tabs={[
          { id: "all", label: `すべて ${count("all")}` },
          { id: "failed", label: `できなかった ${count("failed")}` },
          { id: "pending", label: `順番待ち ${count("pending")}` },
        ]}
        active={status}
        onChange={(id) => {
          setStatus(id as "all" | "failed" | "pending");
          setShown(PAGE);
        }}
      />
      {failed.length > 0 && (
        <div className="job-list-retry">
          <p className="inventory-detail-hint">ほとんどの作業は、このままでも自動でもう一度試します。急ぐときだけ押してください。</p>
          <button type="button" className="secondary" onClick={() => onRetryAll(failed.map((j) => j.id))} disabled={retrying}>
            {retrying ? "送っています..." : `できなかった${failed.length}件を、もう一度試す`}
          </button>
        </div>
      )}
      {loading ? (
        <SkeletonRows />
      ) : visible.length === 0 ? (
        <EmptyState>{status === "failed" ? "できなかった作業はありません。" : status === "pending" ? "順番待ちの作業はありません。" : "まだ作業の記録はありません。"}</EmptyState>
      ) : (
        <>
          <ul className="review-list job-list">
            {visible.slice(0, shown).map((job) => {
              const channel = jobChannel(job.type, job.payload);
              const now = jobStatusText(job, ebayConnected);
              return (
                <li key={job.id}>
                  <button type="button" className="review-list-item" onClick={() => onOpen(job)}>
                    <span className="review-list-body">
                      <span className="review-list-title">{job.productTitle ?? jobTypeText(job.type)}</span>
                      <span className="job-list-meta">
                        <Badge tone={now.tone}>{now.label}</Badge>
                        {[job.productTitle ? jobTypeText(job.type) : null, job.type === "channel_inventory_push" && channel ? `${SITE[channel]}へ` : null, relativeTime(job.updatedAt)].filter(Boolean).join("・")}
                      </span>
                    </span>
                    <ChevronIcon className="review-list-chevron" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          {visible.length > shown && (
            <button type="button" className="secondary" onClick={() => setShown(shown + PAGE)}>
              もっと見る(残り{visible.length - shown}件)
            </button>
          )}
          {visible.length <= shown && older > 0 && <p className="inventory-detail-hint">古い{older.toLocaleString("ja-JP")}件は、ここには出ません。</p>}
        </>
      )}
    </section>
  );
}
