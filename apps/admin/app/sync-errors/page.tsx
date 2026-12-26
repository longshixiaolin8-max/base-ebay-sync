"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { canRetrySyncError } from "@ai-ec/core/sync-error-retry";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { relativeTime } from "@/lib/format";
import { useRequireAuth } from "@/lib/use-require-auth";
import { SkeletonRows, EmptyState } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { DOUBLE_SALE, ERROR_CODE_LABEL, errorLine, laterOrderText, siteName, type ListedSyncError } from "@/lib/sync-error-copy";

export default function SyncErrorsPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [errors, setErrors] = useState<ListedSyncError[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await apiGet<{ syncErrors: ListedSyncError[] }>("/admin/sync-errors?resolved=false");
      // A double sale has a buyer waiting on stock that isn't there: always first.
      setErrors([...res.syncErrors].sort((a, b) => Number(b.errorCode === DOUBLE_SALE) - Number(a.errorCode === DOUBLE_SALE)));
    } catch (err) {
      setLoadError(true);
      notify(`読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (ready) void load();
  }, [ready]);

  async function retry(id: string) {
    setBusyId(id);
    try {
      await apiPost(`/admin/sync-errors/${id}/retry`);
      notify("もう一度試しています。だめだったときは、またここに出ます。", "success");
      await load();
    } catch (err) {
      notify(`もう一度試せませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  async function resolve(id: string) {
    setBusyId(id);
    try {
      await apiPost(`/admin/sync-errors/${id}/resolve`);
      notify("解決済みにしました。", "success");
      await load();
    } catch (err) {
      notify(`解決済みにできませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <Topbar />
      <div className="page">
        <div className="page-header">
          <div>
            <h1>同期エラー</h1>
            <p className="page-lead">
              BASE・eBay とのやりとりで、うまくいかなかったことです。押すと、理由とやることが分かります。
              もう直っているものは「解決済みにする」で消せます。
            </p>
          </div>
        </div>
        {!ready || loading ? (
          <SkeletonRows />
        ) : loadError ? (
          <div className="table-wrapper">
            <EmptyState>
              読み込めませんでした。
              <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={() => load()}>
                もう一度読み込む
              </button>
            </EmptyState>
          </div>
        ) : errors.length === 0 ? (
          <div className="table-wrapper">
            <EmptyState>いま、うまくいっていないことはありません。</EmptyState>
          </div>
        ) : (
          <div className="sync-error-card-list">
            {errors.map((e) => {
              const copy = ERROR_CODE_LABEL[e.errorCode];
              return (
                <div key={e.id} className="sync-error-card">
                  <Link href={`/sync-errors/detail?id=${e.id}`} className="sync-error-card-main">
                    <div className="sync-error-card-head">
                      <span className="badge error">{copy?.title ?? "うまくいきませんでした"}</span>
                      {e.channel && <span className="badge">{siteName(e.channel)}</span>}
                      {e.times > 1 && <span className="badge">{e.times}回</span>}
                    </div>
                    {e.productTitle && <div className="sync-error-card-product">{e.productTitle}</div>}
                    <div className="sync-error-card-message">{errorLine(e)}</div>
                    {laterOrderText(e) && <div className="sync-error-card-message">{laterOrderText(e)}</div>}
                    <div className="sync-error-card-time">
                      {e.times > 1 && "最後は "}
                      {relativeTime(e.createdAt)} ・ {new Date(e.createdAt).toLocaleString("ja-JP")}
                    </div>
                  </Link>
                  <div className="sync-error-card-actions">
                    {canRetrySyncError(e) && (
                      <button type="button" className="secondary" onClick={() => retry(e.id)} disabled={busyId === e.id}>
                        {busyId === e.id ? "処理中..." : "もう一度試す"}
                      </button>
                    )}
                    <button type="button" className="secondary" onClick={() => resolve(e.id)} disabled={busyId === e.id}>
                      {busyId === e.id ? "処理中..." : "解決済みにする"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
