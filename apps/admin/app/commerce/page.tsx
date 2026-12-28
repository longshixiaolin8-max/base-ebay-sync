"use client";

import { channelStateText } from "@/lib/channel-state-copy";
import type { AuditLogEntry } from "@ai-ec/core";
import Link from "next/link";
import { useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { PriceReview } from "@/components/products/PriceReview";
import { SellingSteps } from "@/components/products/SellingSteps";
import { WatcherOffer } from "@/components/products/WatcherOffer";
import { COMMERCE_TABS, centsToYen, commerceCsv, commerceTabRows, costMissingText, marginText, overallMargin, stockCost, yenText, type CommerceRow, type CommerceTab } from "@/lib/commerce-copy";
import { COST_MISSING_ORDERS_HREF, costMissingNote } from "@/lib/cost-missing";
import { useRequireAuth } from "@/lib/use-require-auth";
import { matchesTyped } from "@/lib/search-text";
import { auditEntryText } from "@/lib/audit-action-copy";
import { japanDate } from "@/lib/japan-date";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { CheckIcon, ClockIcon, CoinIcon, DownloadIcon, RefreshIcon } from "@/components/icons";

interface ChannelSyncState {
  channel: string;
  state: "HEALTHY" | "DEGRADED" | "ISOLATED" | "RECOVERING" | "RECONCILING";
}

const UNSOLD_BADGE: Record<CommerceRow["staleLevel"], string> = {
  fresh: "badge ok",
  stale_30: "badge warn",
  stale_60: "badge warn",
  stale_90: "badge error",
};

interface CommerceResponse {
  products: CommerceRow[];
  total: number;
  waitingApproval: number;
  usdPerJpy: number;
}

export default function CommercePage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [data, setData] = useState<CommerceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<CommerceTab>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [baseState, setBaseState] = useState<ChannelSyncState | null>(null);
  const [ebayState, setEbayState] = useState<ChannelSyncState | null>(null);
  /** Null until it is known: an unread number is not zero. */
  const [errorCount, setErrorCount] = useState<number | null>(null);
  const [recentAudit, setRecentAudit] = useState<AuditLogEntry[] | null>(null);
  const [auditFailed, setAuditFailed] = useState(false);

  async function load() {
    setLoading(true);
    setLoadError(false);
    try {
      setData(await apiGet<CommerceResponse>("/admin/commerce-dashboard"));
    } catch (err) {
      setLoadError(true); // not the same as having no products
      notify(`商品を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      setLoading(false);
    }
  }

  function loadAudit() {
    setAuditFailed(false);
    apiGet<{ auditLog: AuditLogEntry[] }>("/admin/audit-log")
      .then((res) => setRecentAudit(res.auditLog.slice(0, 5)))
      .catch(() => setAuditFailed(true));
  }

  useEffect(() => {
    if (!ready) return;
    void load();
    loadAudit();
    apiGet<ChannelSyncState>("/admin/sync/state?channel=base").then(setBaseState).catch(() => {});
    apiGet<ChannelSyncState>("/admin/sync/state?channel=ebay").then(setEbayState).catch(() => {});
    apiGet<{ syncErrors: unknown[] }>("/admin/sync-errors?resolved=false")
      .then((res) => setErrorCount(res.syncErrors.length))
      .catch(() => {});
  }, [ready]);

  async function generateSuggestion(productId: string) {
    setBusyId(productId);
    try {
      const res = await apiPost<{ suggestion: string; suggestedActions: string[] }>(
        `/admin/products/${productId}/stale-suggestion`,
      );
      setSuggestions((prev) => ({
        ...prev,
        [productId]: [res.suggestion, ...res.suggestedActions.map((a) => `・${a}`)].join("\n"),
      }));
    } catch (err) {
      notify(`AIの案を作れませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  async function generateSnsScript(productId: string) {
    setBusyId(productId);
    try {
      await apiPost(`/admin/products/${productId}/sns/script`);
      notify("動画の台本を作りました。", "success");
      await load();
    } catch (err) {
      notify(`動画の台本を作れませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  async function copyScript(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify("コピーしました。", "success");
    } catch {
      notify("コピーできませんでした。文章を長押しして選んでください。");
    }
  }

  function exportCsv() {
    const blob = new Blob(["\uFEFF" + commerceCsv(filtered, usdPerJpy)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `profit-${japanDate()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const rows = data?.products ?? [];
  const usdPerJpy = data?.usdPerJpy ?? 1; // never shown before the figures are there
  const cost = stockCost(rows);
  const costNote = costMissingNote(rows.reduce((sum, r) => sum + r.costMissingOrders, 0));
  const unsoldCount = rows.filter(COMMERCE_TABS[1]!.has).length;
  const filtered = commerceTabRows(rows, tab).filter((r) => matchesTyped([r.title, r.sku], query));
  const partial = data !== null && data.total > rows.length;
  const syncOk = baseState?.state === "HEALTHY" && ebayState?.state === "HEALTHY";

  return (
    <>
      <Topbar onSearch={setQuery} />
      <div className="page">
        <div className="page-header">
          <div>
            <h1>利益と売れ行き</h1>
            <p className="page-lead">商品ごとの利益と、長く売れていない商品が分かります。</p>
          </div>
          <div style={{ display: "flex", gap: "0.6rem" }}>
            <button type="button" className="secondary" onClick={exportCsv} disabled={filtered.length === 0}>
              <DownloadIcon /> 表計算用に保存(CSV)
            </button>
            <button type="button" onClick={() => void load()} disabled={loading}>
              <RefreshIcon /> 更新
            </button>
          </div>
        </div>

        {!ready || loading ? (
          <SkeletonRows count={3} />
        ) : loadError && !data ? (
          <div className="table-wrapper">
            <LoadFailed onRetry={() => void load()} />
          </div>
        ) : (
          <>
            {baseState && ebayState && !syncOk && (
              <div className="status-bar warn">
                <div className="status-bar-left">
                  <span className="status-dot warn" />
                  BASE: {channelStateText(baseState.state)}・eBay: {channelStateText(ebayState.state)}
                </div>
                <Link href="/channel-sync">くわしく見る</Link>
              </div>
            )}

            <div className="kpi-grid" style={{ marginTop: "1rem" }}>
              <div className="kpi-card">
                <span className="stat-card-icon blue">
                  <CoinIcon width={18} height={18} />
                </span>
                <div className="kpi-value">{yenText(cost.yen)}</div>
                <div className="kpi-label">在庫の仕入れ額</div>
                <div className="kpi-sub">
                  {cost.missing > 0 ? `仕入れ値が未入力の${cost.missing}商品は入っていません` : "すべての商品の合計です"}
                </div>
              </div>
              <div className="kpi-card">
                <span className="stat-card-icon green">
                  <CoinIcon width={18} height={18} />
                </span>
                <div className="kpi-value">{marginText(overallMargin(rows))}</div>
                <div className="kpi-label">利益率</div>
                <div className="kpi-sub">これまでの注文から。未入力の手数料や送料は引かれていません</div>
              </div>
              <div className="kpi-card">
                <span className="stat-card-icon orange">
                  <ClockIcon width={18} height={18} />
                </span>
                <div className="kpi-value">{unsoldCount}商品</div>
                <div className="kpi-label">30日以上売れていない</div>
                <div className="kpi-sub">最後に売れた日(まだなら登録した日)から数えます</div>
              </div>
            </div>
            {costNote && (
              <p className="inventory-detail-hint cost-missing-hint">
                {costNote}
                <Link href={COST_MISSING_ORDERS_HREF}>その注文を見る</Link>
              </p>
            )}

            {rows.length === 0 ? (
              <div className="table-wrapper" style={{ marginTop: "1.25rem" }}>
                <EmptyState>
                  商品がまだありません。BASEの商品は自動で取り込まれます(最短15分ごと)。まだつないでいない場合は
                  <Link href="/onboarding">BASE・eBayの接続</Link>からつないでください。
                </EmptyState>
              </div>
            ) : (
              <>
                <div className="filter-tabs" style={{ marginTop: "1.25rem", marginBottom: "0.75rem" }}>
                  {COMMERCE_TABS.map((t) => (
                    <button key={t.id} type="button" className="filter-tab" data-active={tab === t.id} onClick={() => setTab(t.id)}>
                      {t.label} ({rows.filter(t.has).length})
                    </button>
                  ))}
                </div>

                {partial && (
                  <p className="inventory-detail-hint" style={{ marginBottom: "0.75rem" }}>
                    全{data.total}商品のうち、最近更新された{rows.length}商品で計算しています。
                  </p>
                )}

                {filtered.length === 0 ? (
                  <div className="table-wrapper">
                    <EmptyState>該当する商品がありません。</EmptyState>
                  </div>
                ) : (
                  <div className="product-card-list" style={{ alignItems: "start" }}>
                    {filtered.map((row) => {
                      const expanded = expandedId === row.productId;
                      return (
                        <div key={row.productId} className="product-card" style={{ flexDirection: "column", alignItems: "stretch" }}>
                          <button
                            type="button"
                            onClick={() => setExpandedId(expanded ? null : row.productId)}
                            style={{
                              display: "flex",
                              gap: "0.75rem",
                              alignItems: "flex-start",
                              background: "none",
                              color: "var(--fg)", // a button's own colour is white
                              border: "none",
                              padding: 0,
                              textAlign: "left",
                              cursor: "pointer",
                              width: "100%",
                            }}
                          >
                            {row.images?.[0] ? <img src={row.images[0]} alt="" className="product-card-thumb" /> : <div className="product-card-thumb" />}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", alignItems: "center" }}>
                                {row.staleLevel !== "fresh" && <span className={UNSOLD_BADGE[row.staleLevel]}>{row.daysUnsold}日売れていない</span>}
                              </div>
                              <div style={{ fontWeight: 700, marginTop: "0.2rem" }}>{row.title}</div>
                              <div style={{ color: "var(--fg-subtle)", fontSize: "0.8rem" }}>{row.sku}</div>
                              <div style={{ display: "flex", gap: "1rem", fontSize: "0.8rem", marginTop: "0.35rem", flexWrap: "wrap" }}>
                                <span>在庫 {row.inventory ? `${row.inventory.onHand}個` : "—"}</span>
                                <span style={{ color: row.netProfitUsdCents < 0 ? "var(--danger)" : undefined }}>
                                  {row.revenueUsdCents > 0 ? `利益 ${yenText(centsToYen(row.netProfitUsdCents, usdPerJpy))}(${marginText(row.profitMarginBasisPoints)})` : "まだ売れていません"}
                                </span>
                                {costMissingText(row) && <span style={{ color: "var(--fg-muted)" }}>{costMissingText(row)}</span>}
                              </div>
                            </div>
                            <span style={{ color: "var(--fg-subtle)", flexShrink: 0 }}>{expanded ? "▲" : "▼"}</span>
                          </button>

                          {expanded && (
                            <div style={{ marginTop: "0.9rem", borderTop: "1px solid var(--border)", paddingTop: "0.9rem" }}>
                              {row.staleLevel !== "fresh" && <SellingSteps row={row} />}
                              <div className="section-eyebrow" style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
                                価格の見直し
                              </div>
                              {row.channelStatus.ebay === "published" ? (
                                <PriceReview productId={row.productId} listedUsdCents={row.currentEbayPriceUsdCents} />
                              ) : (
                                <p className="inventory-detail-hint">まだ eBay に出ていません。出品すると、ここで価格を見直せます。</p>
                              )}

                              {row.staleLevel !== "fresh" && row.channelStatus.ebay === "published" && <WatcherOffer productId={row.productId} />}

                              {row.staleLevel !== "fresh" && (
                                <button
                                  type="button"
                                  className="secondary"
                                  style={{ width: "100%", marginTop: "0.9rem" }}
                                  onClick={() => generateSuggestion(row.productId)}
                                  disabled={busyId === row.productId}
                                >
                                  {busyId === row.productId ? "作っています..." : "売るための案をAIに聞く(AIを1回使います)"}
                                </button>
                              )}
                              {suggestions[row.productId] && (
                                <pre className="ai-text">{suggestions[row.productId]}</pre>
                              )}

                              {row.snsScript && (
                                <div style={{ marginTop: "0.9rem" }}>
                                  <div className="section-eyebrow">英語の動画台本(Reels・TikTok用)</div>
                                  <pre className="ai-text">{row.snsScript}</pre>
                                  <button type="button" className="secondary" onClick={() => void copyScript(row.snsScript!)}>
                                    台本をコピー
                                  </button>
                                </div>
                              )}
                              <button
                                type="button"
                                className="secondary"
                                style={{ width: "100%", marginTop: "0.5rem" }}
                                onClick={() => generateSnsScript(row.productId)}
                                disabled={busyId === row.productId}
                              >
                                {busyId === row.productId ? "作っています..." : `英語の動画台本をAIで${row.snsScript ? "作り直す" : "作る"}(AIを1回使います)`}
                              </button>

                              <Link href={`/products/detail?id=${row.productId}`} className="button secondary" style={{ width: "100%", marginTop: "0.6rem", display: "block", textAlign: "center" }}>
                                商品のページを開く
                              </Link>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            <div className="two-col-grid" style={{ marginTop: "1.5rem" }}>
              <div className="card card-pad">
                <h2 style={{ marginBottom: "0.5rem" }}>対応が必要</h2>
                <Link href="/drafts" className="attention-item">
                  確認待ちの商品 <span className="badge warn">{data?.waitingApproval ?? 0}件</span>
                </Link>
                <Link href="/sync-errors" className="attention-item">
                  同期エラー <span className={errorCount === null ? "badge" : "badge error"}>{errorCount === null ? "—" : `${errorCount}件`}</span>
                </Link>
              </div>
              <div className="card card-pad">
                <h2 style={{ marginBottom: "0.5rem" }}>最近の操作</h2>
                {auditFailed ? (
                  <LoadFailed onRetry={loadAudit} />
                ) : recentAudit === null ? (
                  <SkeletonRows count={3} />
                ) : recentAudit.length === 0 ? (
                  <EmptyState>まだ記録がありません。</EmptyState>
                ) : (
                  recentAudit.map((entry) => (
                    <div key={entry.id} className="recent-sync-item">
                      <CheckIcon />
                      <div>
                        <div>{auditEntryText(entry)}</div>
                        {entry.productTitle && <div className="activity-feed-product">{entry.productTitle}</div>}
                        <div className="recent-sync-time">{new Date(entry.createdAt).toLocaleString("ja-JP")}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}
