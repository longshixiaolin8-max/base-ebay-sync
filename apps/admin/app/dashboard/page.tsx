"use client";

import type { AuditLogEntry, ChannelSyncState, Readiness } from "@ai-ec/core";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { PlanUsageCard } from "@/components/dashboard/PlanUsageCard";
import { EbaySandboxNotice } from "@/components/EbaySandboxNotice";
import { homeStatus, homeTodo, ordersByShopText, yenFromUsdCents, type HomeTodo } from "@/lib/home";
import { useNavCounts } from "@/lib/use-nav-counts";
import { useRequireAuth } from "@/lib/use-require-auth";
import { SkeletonRows, EmptyState } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { TrendChart } from "@/components/TrendChart";
import { ActivityFeed } from "@/components/dashboard/ActivityFeed";

interface DashboardSummary {
  currentMonth: { revenueUsdCents: number; netProfitUsdCents: number; orderCount: number; ordersByChannel: Record<string, number> };
  previousMonth: { revenueUsdCents: number; orderCount: number };
  trend: Array<{ date: string; channelRevenueUsdCents: Record<string, number> }>;
  ebayPublishedCount: number;
  basePublishedCount: number;
}

interface ReadinessResponse extends Readiness {
  fx: { usdPerJpy: number; rateDate: string; fresh: boolean } | null;
  autoPublish: { maxPerDay: number; publishedToday: number };
}

interface ChannelState {
  state: ChannelSyncState;
  reasons: string[];
}

function formatYen(n: number): string {
  return `¥${Math.round(n).toLocaleString("ja-JP")}`;
}

/**
 * ホーム: one look answers "is it working?" (auto-publish status), "what do I need to do?"
 * (a short list, each with its button) and "how is it going?" (four numbers). The detailed
 * monitoring that used to fill this page lives under 「くわしい画面」 in the menu.
 */
export default function HomePage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const counts = useNavCounts(ready);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [channels, setChannels] = useState<{ base: ChannelState | null; ebay: ChannelState | null }>({ base: null, ebay: null });
  const [activity, setActivity] = useState<AuditLogEntry[]>([]);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(() => {
    setLoadError(false);
    apiGet<DashboardSummary>("/admin/dashboard/summary")
      .then(setSummary)
      .catch((err) => {
        setLoadError(true);
        notify(`ホームの読み込みに失敗しました: ${apiErrorText(err)}`);
      });
    apiGet<ReadinessResponse>("/admin/auto-publish/readiness").then(setReadiness).catch(() => {});
    Promise.all([
      apiGet<ChannelState>("/admin/sync/state?channel=base").catch(() => null),
      apiGet<ChannelState>("/admin/sync/state?channel=ebay").catch(() => null),
    ]).then(([base, ebay]) => setChannels({ base, ebay }));
    apiGet<{ auditLog: AuditLogEntry[] }>("/admin/audit-log")
      .then((r) => setActivity(r.auditLog.slice(0, 6)))
      .catch(() => {});
  }, [notify]);

  useEffect(() => {
    if (ready) load();
  }, [ready, load]);

  async function reconnect(channel: "base" | "ebay") {
    try {
      const res = await apiGet<{ url: string }>(`/admin/oauth/${channel}/authorize-url`);
      if (!window.open(res.url, "_blank", "noopener,noreferrer")) {
        notify(`ポップアップがブロックされました。次のURLを開いて接続してください: ${res.url}`);
      }
    } catch (err) {
      notify(`接続の開始に失敗しました: ${apiErrorText(err)}`);
    }
  }

  const status = readiness ? homeStatus(readiness) : null;
  const todo: HomeTodo[] = useMemo(
    () =>
      homeTodo(counts.today, {
        base: channels.base?.state ?? null,
        ebay: channels.ebay?.state ?? null,
        baseReasons: channels.base?.reasons ?? [],
        ebayReasons: channels.ebay?.reasons ?? [],
      }),
    [counts.today, channels],
  );

  const usdPerJpy = readiness?.fx?.usdPerJpy ?? null;
  const revenue = summary ? yenFromUsdCents(summary.currentMonth.revenueUsdCents, usdPerJpy) : null;
  const trend = useMemo(
    () =>
      (summary?.trend ?? []).map((t) => ({
        date: t.date,
        base: t.channelRevenueUsdCents.base ?? 0,
        ebay: t.channelRevenueUsdCents.ebay ?? 0,
      })),
    [summary],
  );
  const hasTrend = trend.some((t) => t.base !== 0 || t.ebay !== 0);

  return (
    <>
      <Topbar />
      <div className="page page-wide">
        <h1 style={{ margin: "0 0 1rem", fontSize: "1.4rem" }}>ホーム</h1>
        {!ready ? (
          <SkeletonRows count={4} />
        ) : loadError && !summary ? (
          <div className="table-wrapper">
            <EmptyState>
              読み込みに失敗しました。
              <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={() => load()}>
                もう一度読み込む
              </button>
            </EmptyState>
          </div>
        ) : (
          <div className="home">
            <EbaySandboxNotice />
            {status && (
              <section className="home-status" data-tone={status.tone} aria-label="自動出品の状態">
                <span className="home-status-mark" aria-hidden>
                  {status.tone === "ok" ? "✓" : status.remaining}
                </span>
                <div className="home-status-text">
                  <p className="home-status-title">{status.title}</p>
                  <p className="home-status-sub">{status.sub}</p>
                </div>
                {status.action && (
                  <Link href={status.action.href} className={`button-link${status.tone === "ok" ? " secondary" : ""}`}>
                    {status.action.label}
                  </Link>
                )}
              </section>
            )}

            <section className="home-card" id="todo" aria-label="やること">
              <h2>やること{todo.length > 0 ? `（${todo.length}件）` : ""}</h2>
              {!counts.today ? (
                <p className="home-empty">確認しています...</p>
              ) : todo.length === 0 ? (
                <p className="home-empty">いまやることはありません。新しい注文や確認が必要な商品があれば、ここに出ます。</p>
              ) : (
                <ul className="home-todo">
                  {todo.map((t) => (
                    <li key={t.key}>
                      <span className="home-todo-text">
                        <span className="home-todo-label">{t.label}</span>
                        {t.urgent && <span className="home-todo-urgent">急ぎ</span>}
                        {t.hint && <span className="home-todo-hint">{t.hint}</span>}
                      </span>
                      {t.reconnect ? (
                        <button type="button" onClick={() => void reconnect(t.reconnect!)}>
                          {t.action}
                        </button>
                      ) : (
                        <Link href={t.href} className={`button-link${t.urgent ? "" : " secondary"}`}>
                          {t.action}
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <PlanUsageCard />

            <div className="home-stats">
              <Link href="/products/" className="home-stat">
                <div className="home-stat-label">BASEの商品</div>
                <div className="home-stat-value">{summary ? summary.basePublishedCount.toLocaleString() : "—"}</div>
                <div className="home-stat-sub">件（このサービスで管理）</div>
              </Link>
              <Link href="/products/" className="home-stat">
                <div className="home-stat-label">eBayに出品中</div>
                <div className="home-stat-value">{summary ? summary.ebayPublishedCount.toLocaleString() : "—"}</div>
                <div className="home-stat-sub">件</div>
              </Link>
              <Link href="/drafts/" className="home-stat">
                <div className="home-stat-label">確認待ち</div>
                <div className="home-stat-value">{counts.today ? counts.badges.review : "—"}</div>
                <div className="home-stat-sub">件（出品前の確認）</div>
              </Link>
              <Link href="/orders/" className="home-stat">
                <div className="home-stat-label">今月の注文</div>
                <div className="home-stat-value">{summary ? summary.currentMonth.orderCount.toLocaleString() : "—"}</div>
                <div className="home-stat-sub">{summary ? ordersByShopText(summary.currentMonth.ordersByChannel, summary.previousMonth.orderCount) : "—"}</div>
              </Link>
              <Link href="/analytics/" className="home-stat">
                <div className="home-stat-label">今月の売上</div>
                <div className="home-stat-value">
                  {revenue === null ? "—" : revenue.yen !== null ? formatYen(revenue.yen) : `$${(revenue.usd).toLocaleString("en-US")}`}
                </div>
                <div className="home-stat-sub">{revenue?.yen !== null && revenue ? "ドルの売上は円に換算" : "円換算は為替の取得後"}</div>
              </Link>
            </div>

            <div className={hasTrend ? "home-two" : undefined}>
              {hasTrend && (
                <section className="home-card" aria-label="売上の推移">
                  <h2>売上の推移（直近14日）</h2>
                  <TrendChart data={trend} formatValue={(c) => `$${(c / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`} />
                </section>
              )}
              <section className="home-card" aria-label="最近のできごと">
                <h2>
                  最近のできごと
                  <Link href="/audit-log/" style={{ float: "right", fontSize: "0.8rem", fontWeight: 500 }}>
                    すべて見る
                  </Link>
                </h2>
                <ActivityFeed entries={activity} />
              </section>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
