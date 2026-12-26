"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { canRetrySyncError } from "@ai-ec/core/sync-error-retry";
import { ApiError, apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EbayStockBox } from "@/components/inventory/EbayStockBox";
import { StockRebuildBox } from "@/components/inventory/StockRebuildBox";
import { SkeletonRows } from "@/components/Skeleton";
import { RefusalText } from "@/components/products/DraftChecks";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { ERROR_CODE_LABEL, errorReason, laterOrderText, siteName, type ListedSyncError } from "@/lib/sync-error-copy";

interface InventoryBreakdown {
  onHand: number;
  available: number;
  sellableByChannel: Record<string, number>;
}

/** Their general cause ("eBay did not take it") adds nothing under eBay's own reason. */
const SENT_TO_EBAY = new Set(["ebay_publish_failed", "ebay_update_failed"]);

function SyncErrorDetailInner() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const id = searchParams.get("id");

  const [error, setError] = useState<ListedSyncError | null>(null);
  const [inventory, setInventory] = useState<InventoryBreakdown | null>(null);
  const [history, setHistory] = useState<ListedSyncError[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadFailed(false);
    try {
      const found = await apiGet<{ error: ListedSyncError; history: ListedSyncError[] }>(`/admin/sync-errors/${id}`).catch((err) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      });
      setError(found?.error ?? null);
      setHistory(found?.history ?? []);
      setInventory(found?.error.productId ? await apiGet<InventoryBreakdown>(`/admin/products/${found.error.productId}/inventory-breakdown`).catch(() => null) : null);
    } catch (err) {
      setLoadFailed(true);
      notify(`読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      setLoading(false);
    }
  }, [id, notify]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  async function retry() {
    if (!error || busy) return;
    setBusy(true);
    try {
      await apiPost(`/admin/sync-errors/${error.id}/retry`);
      notify("もう一度試しています。だめだったときは、また一覧に出ます。", "success");
      await load();
    } catch (err) {
      notify(`もう一度試せませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function resolve() {
    if (!error || busy) return;
    setBusy(true);
    try {
      await apiPost(`/admin/sync-errors/${error.id}/resolve`);
      notify("解決済みにしました。", "success");
      router.push("/sync-errors");
    } catch (err) {
      notify(`解決済みにできませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function reconnect(channel: "base" | "ebay") {
    setReconnecting(true);
    try {
      const res = await apiGet<{ url: string }>(`/admin/oauth/${channel}/authorize-url`);
      if (!window.open(res.url, "_blank", "noopener,noreferrer")) {
        notify(`新しい画面を開けませんでした。次のURLを開いて、つないでください: ${res.url}`);
      }
    } catch (err) {
      notify(`つなぐ画面を開けませんでした: ${apiErrorText(err)}`);
    } finally {
      setReconnecting(false);
    }
  }

  const copy = error ? ERROR_CODE_LABEL[error.errorCode] : undefined;
  const reason = error ? errorReason(error) : null;

  return (
    <>
      <Topbar />
      <div className="page">
        <div className="page-header">
          <button type="button" className="button secondary" onClick={() => router.push("/sync-errors")}>
            ← 一覧へ戻る
          </button>
        </div>

        {!ready || loading ? (
          <SkeletonRows />
        ) : loadFailed || !error ? (
          <div className="table-wrapper" style={{ padding: "2rem", textAlign: "center", color: "var(--fg-subtle)" }}>
            {loadFailed ? (
              <>
                読み込めませんでした。
                <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={() => load()}>
                  もう一度読み込む
                </button>
              </>
            ) : (
              "このお知らせは見つかりませんでした。"
            )}
          </div>
        ) : (
          <div className="detail-doc">
            <section className="card card-pad">
              <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
                <span className={error.resolved ? "badge ok" : "badge error"}>{error.resolved ? "解決済み" : "要確認"}</span>
                {error.channel && <span className="badge">{siteName(error.channel)}</span>}
                {error.times > 1 && <span className="badge">{error.times}回</span>}
              </div>
              <h2 style={{ margin: "0.5rem 0 0.2rem" }}>{copy?.title ?? "うまくいきませんでした"}</h2>
              {error.productTitle && <div className="sync-error-card-product">{error.productTitle}</div>}
              {laterOrderText(error) && <div className="sync-error-card-product">{laterOrderText(error)}</div>}
              <p style={{ margin: "0.4rem 0 0" }}>{copy?.summary}</p>
              <div className="sync-error-card-time">
                {error.times > 1 && `${new Date(error.firstAt).toLocaleString("ja-JP")} から。最後は `}
                {new Date(error.createdAt).toLocaleString("ja-JP")}
              </div>
            </section>

            <section className="card card-pad">
              <div className="section-eyebrow">理由</div>
              {reason && (
                <p style={{ margin: "0.4rem 0", fontWeight: 600 }}>
                  <RefusalText text={reason} />
                </p>
              )}
              {(!reason || (copy && !SENT_TO_EBAY.has(error.errorCode))) && <p style={{ margin: "0.4rem 0" }}>{copy?.cause ?? "理由の説明がまだありません。下の「技術的な詳細」をサポートに送ってください。"}</p>}
            </section>

            <section className="card card-pad">
              <div className="section-eyebrow">やること</div>
              <ol style={{ margin: "0.5rem 0 0", paddingLeft: "1.3rem" }}>
                {(copy?.steps ?? ["何度も続くときは、サポートにご連絡ください。"]).map((step, i) => (
                  <li key={i} style={{ marginBottom: "0.3rem" }}>
                    {step}
                  </li>
                ))}
              </ol>
              <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0, marginTop: "0.9rem" }}>
                {canRetrySyncError(error) && (
                  <button type="button" onClick={retry} disabled={busy}>
                    {busy ? "処理中..." : "もう一度試す"}
                  </button>
                )}
                {error.productId && (
                  <Link href={`/products/detail/?id=${error.productId}`} className="button secondary">
                    商品のページを開く
                  </Link>
                )}
                {copy?.reconnectChannel && (
                  <button type="button" className="secondary" onClick={() => reconnect(copy.reconnectChannel!)} disabled={reconnecting}>
                    {reconnecting ? "処理中..." : `${siteName(copy.reconnectChannel)} をつなぎ直す`}
                  </button>
                )}
                {copy?.actionHref && (
                  <Link href={copy.actionHref} className="button secondary">
                    {copy.actionLabel}
                  </Link>
                )}
                {!error.resolved && (
                  <button type="button" className="secondary" onClick={resolve} disabled={busy}>
                    解決済みにする
                  </button>
                )}
              </div>
            </section>

            {error.errorCode === "inventory_drift" && !error.resolved && error.productId && (
              <section className="card card-pad">
                <div className="section-eyebrow">在庫を記録と照らし合わせる</div>
                <StockRebuildBox productId={error.productId} checkNow onNotify={notify} onApplied={load} />
              </section>
            )}

            {error.errorCode === "inventory_drift" && error.channel === "ebay" && !error.resolved && error.productId && (
              <section className="card card-pad">
                <div className="section-eyebrow">eBay に出ている在庫</div>
                <EbayStockBox productId={error.productId} onNotify={notify} onMatched={load} />
              </section>
            )}

            {inventory && (
              <section className="card card-pad">
                <div className="section-eyebrow">このサービスの在庫</div>
                <div className="detail-metric-grid">
                  <div className="detail-metric">
                    <div className="detail-metric-value">{inventory.onHand}</div>
                    <div className="detail-metric-label">手元の数</div>
                  </div>
                  <div className="detail-metric">
                    <div className="detail-metric-value">{inventory.available}</div>
                    <div className="detail-metric-label">売れる数</div>
                  </div>
                </div>
                <p style={{ fontSize: "0.78rem", color: "var(--fg-subtle)" }}>
                  {Object.entries(inventory.sellableByChannel)
                    .map(([ch, qty]) => `${siteName(ch)} で売れる数 ${qty}点`)
                    .join(" / ")}
                </p>
              </section>
            )}

            {history.length > 1 && (
              <section className="card card-pad">
                <div className="section-eyebrow">この商品のこれまで</div>
                <ul style={{ margin: "0.5rem 0 0", padding: 0, listStyle: "none" }}>
                  {history.map((h) => (
                    <li
                      key={h.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        padding: "0.4rem 0",
                        borderBottom: "1px solid var(--border)",
                        fontSize: "0.85rem",
                      }}
                    >
                      <span>{ERROR_CODE_LABEL[h.errorCode]?.title ?? "うまくいきませんでした"}({h.resolved ? "解決済み" : "まだ"})</span>
                      <span style={{ color: "var(--fg-subtle)" }}>{new Date(h.createdAt).toLocaleString("ja-JP")}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <details className="card card-pad">
              <summary style={{ cursor: "pointer", fontWeight: 600 }}>技術的な詳細</summary>
              <dl className="kv-list">
                <div>
                  <dt>エラーコード</dt>
                  <dd>{error.errorCode}</dd>
                </div>
                <div>
                  <dt>ジョブID</dt>
                  <dd>{error.jobId ?? "—"}</dd>
                </div>
              </dl>
              <p style={{ fontSize: "0.82rem", marginTop: "0.5rem", whiteSpace: "pre-wrap" }}>{error.errorMessage}</p>
            </details>
          </div>
        )}
      </div>
    </>
  );
}

export default function SyncErrorDetailPage() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <SyncErrorDetailInner />
    </Suspense>
  );
}
