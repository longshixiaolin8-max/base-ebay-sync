"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { exchangeText, workText } from "@/lib/health-copy";
import { useRequireAuth } from "@/lib/use-require-auth";
import { SkeletonRows, EmptyState } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { Badge } from "@/components/ui/Badge";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/Toast";
import { RefreshIcon } from "@/components/icons";

interface Exchange {
  score: number;
  successCount: number;
  failureCount: number;
  totalEventCount: number;
}

interface ShopHealth {
  windowHours: number;
  syncSuccessRate: { base: Exchange; ebay: Exchange };
  stock: { found: number; open: number };
  english: { made: number; open: number };
  stopped: { type: string; count: number }[];
}

const PERIODS = [
  { hours: 24, label: "24時間" },
  { hours: 24 * 7, label: "7日間" },
  { hours: 24 * 30, label: "30日間" },
];

export default function SystemHealthPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [windowHours, setWindowHours] = useState(24);
  const [data, setData] = useState<ShopHealth | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await apiGet<ShopHealth>(`/admin/slo?windowHours=${windowHours}`));
    } catch (err) {
      setData(null);
      notify(`システムの状態を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      setLoading(false);
    }
  }, [windowHours, notify]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  const openIssues = data ? data.stock.open + data.english.open : 0;

  return (
    <>
      <Topbar />
      <div className="page">
        <PageHeader
          title="システムの状態"
          lead="あなたのお店の作業が、うまく進んでいるかのまとめです。困ったときだけ見れば大丈夫です。"
          actions={
            <>
              <div className="filter-tabs">
                {PERIODS.map(({ hours, label }) => (
                  <button key={hours} type="button" className="filter-tab" data-active={windowHours === hours} onClick={() => setWindowHours(hours)}>
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" className="secondary" onClick={() => void load()} disabled={loading}>
                <RefreshIcon /> 更新
              </button>
            </>
          }
        />

        {!ready || loading ? (
          <SkeletonRows count={4} />
        ) : !data ? (
          <div className="card card-pad">
            <EmptyState>読み込めませんでした。「更新」を押してください。</EmptyState>
          </div>
        ) : (
          <>
            {openIssues > 0 && (
              <div className="auth-callout warn" style={{ marginBottom: "1rem" }}>
                <Link href="/sync-errors">まだ直っていないことがあります。「同期エラー」で理由とやることを見る</Link>
              </div>
            )}
            <div className="two-col-grid">
              {(["base", "ebay"] as const).map((site) => {
                const c = data.syncSuccessRate[site];
                const text = exchangeText(c);
                return (
                  <section key={site} className="card card-pad">
                    <div className="health-head">
                      <h2>{site === "base" ? "BASE" : "eBay"} とのやりとり</h2>
                      <Badge tone={text.tone}>{text.label}</Badge>
                    </div>
                    <dl className="kv-list">
                      <div>
                        <dt>うまくいった商品</dt>
                        <dd>{c.successCount}件</dd>
                      </div>
                      <div>
                        <dt>失敗した数</dt>
                        <dd>{c.failureCount}件</dd>
                      </div>
                    </dl>
                  </section>
                );
              })}
              <section className="card card-pad">
                <div className="health-head">
                  <h2>在庫の数のずれ</h2>
                  <Badge tone={data.stock.open > 0 ? "error" : "ok"}>{data.stock.open > 0 ? `${data.stock.open}件が未解決` : "未解決なし"}</Badge>
                </div>
                <dl className="kv-list">
                  <div>
                    <dt>この期間に見つかった数</dt>
                    <dd>{data.stock.found}件</dd>
                  </div>
                </dl>
              </section>
              <section className="card card-pad">
                <div className="health-head">
                  <h2>英語の出品文</h2>
                  <Badge tone={data.english.open > 0 ? "error" : "ok"}>{data.english.open > 0 ? `${data.english.open}件が作れていません` : "失敗なし"}</Badge>
                </div>
                <dl className="kv-list">
                  <div>
                    <dt>この期間に作れた商品</dt>
                    <dd>{data.english.made}件</dd>
                  </div>
                </dl>
              </section>
            </div>

            <section className="card card-pad" style={{ marginTop: "1.25rem" }}>
              <h2>途中で止まった作業</h2>
              {data.stopped.length === 0 ? (
                <EmptyState>この期間に止まった作業はありません。</EmptyState>
              ) : (
                <>
                  <p className="inventory-detail-hint">何度か試しても終わらなかった作業です。理由は「同期エラー」に出ています。</p>
                  {data.stopped.map(({ type, count }) => (
                    <div key={type} className="dashboard-sync-row">
                      <span>{workText(type)}</span>
                      <Badge tone="error">{count}件</Badge>
                    </div>
                  ))}
                </>
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
