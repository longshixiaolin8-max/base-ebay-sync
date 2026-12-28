"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { describeConnectError, describeConnectionsLoadError, goConnect } from "@/lib/channel-connect";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { PageHeader } from "@/components/ui/PageHeader";
import { ConnectionCard } from "@/components/channel-sync/ConnectionCard";
import { JobDetailDrawer } from "@/components/channel-sync/JobDetailDrawer";
import { JobList } from "@/components/channel-sync/JobList";
import type { ConnectionsResponse, SyncJobCounts, SyncJobRow } from "@/components/channel-sync/types";

/** 同期の状況: is each site connected, and what was sent to it. Errors have their own page. */
export default function ChannelSyncPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [connections, setConnections] = useState<ConnectionsResponse | null>(null);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState<"base" | "ebay" | null>(null);
  const [errorCount, setErrorCount] = useState<number | null>(null);
  const [jobs, setJobs] = useState<SyncJobRow[] | null>(null);
  const [counts, setCounts] = useState<SyncJobCounts | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [detailJob, setDetailJob] = useState<SyncJobRow | null>(null);
  const [retrying, setRetrying] = useState(false);

  const loadJobs = useCallback(async () => {
    try {
      const res = await apiGet<{ jobs: SyncJobRow[]; counts: SyncJobCounts }>("/admin/sync/jobs");
      setJobs(res.jobs);
      setCounts(res.counts);
      setJobsError(null);
    } catch (err) {
      setJobsError(apiErrorText(err));
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    void loadJobs();
    apiGet<ConnectionsResponse>("/admin/sync/connections").then(setConnections, (err: unknown) => setConnectionsError(describeConnectionsLoadError(err)));
    // Only a shortcut to the errors page: without it, the page still says everything else.
    apiGet<{ syncErrors: unknown[] }>("/admin/sync-errors?resolved=false").then((res) => setErrorCount(res.syncErrors.length), () => undefined);
  }, [ready, loadJobs]);

  async function reconnect(channel: "base" | "ebay") {
    setRedirecting(channel);
    try {
      await goConnect(channel);
    } catch (err) {
      notify(describeConnectError(channel, err));
      setRedirecting(null);
    }
  }

  async function retry(ids: string[]) {
    setRetrying(true);
    try {
      if (ids.length === 1) await apiPost(`/admin/sync/jobs/${ids[0]}/retry`);
      else await apiPost("/admin/sync/jobs/bulk-retry", { ids });
      notify("もう一度送ります。15分ほどしてから、この画面で確かめてください。", "success");
      setDetailJob(null);
      await loadJobs();
    } catch (err) {
      notify(`もう一度試せませんでした: ${apiErrorText(err)}`);
    } finally {
      setRetrying(false);
    }
  }

  const ebayConnected = connections?.ebay.connected ?? true;

  return (
    <>
      <Topbar />
      <div className="page">
        <PageHeader title="同期の状況" lead="BASE・eBay とのつながりと、このサービスが送った作業の記録です。ふだんは見なくても、自動で動いています。" />

        <div className="channel-sync-connections">
          {(["base", "ebay"] as const).map((channel) => (
            <ConnectionCard
              key={channel}
              channel={channel}
              detail={connections?.[channel] ?? null}
              loading={!connections && !connectionsError}
              onReconnect={() => void reconnect(channel)}
              loadError={connectionsError}
              redirecting={redirecting === channel}
            />
          ))}
        </div>

        {errorCount !== null && errorCount > 0 && (
          <p className="channel-sync-errors">
            <Link href="/sync-errors">直っていない同期エラーが{errorCount}件あります。理由とやることを見る</Link>
          </p>
        )}

        {jobsError ? (
          <p role="alert">作業の記録を読み込めませんでした: {jobsError}</p>
        ) : (
          <JobList jobs={jobs ?? []} counts={counts} loading={jobs === null} ebayConnected={ebayConnected} onRetryAll={(ids) => void retry(ids)} retrying={retrying} onOpen={setDetailJob} />
        )}
      </div>

      <JobDetailDrawer job={detailJob} ebayConnected={ebayConnected} onClose={() => setDetailJob(null)} onRetry={(id) => void retry([id])} retrying={retrying} />
    </>
  );
}
