"use client";

import Link from "next/link";
import { ebayUpdateRefused, productOriginLabel } from "@/lib/channel-status";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { apiGet, apiPost, apiErrorText } from "@/lib/api-client";
import { EBAY_INSERTION_FEE_NOTICE } from "@ai-ec/core/ebay-fee-preset";
import { relativeTime } from "@/lib/format";
import { useRequireAuth } from "@/lib/use-require-auth";
import { SkeletonRows, EmptyState } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { MoreIcon } from "@/components/icons";
import { PageHeader } from "@/components/ui/PageHeader";
import { KpiCard } from "@/components/ui/KpiCard";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { Checkbox } from "@/components/ui/Checkbox";
import { Pagination } from "@/components/ui/Pagination";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { BoxIcon, TagIcon, FileIcon, CartIcon, AlertIcon } from "@/components/icons";
import { lookFirstJa, splitForApproval } from "@/lib/bulk-approval";
import { ProductPreviewDrawer } from "@/components/products/ProductPreviewDrawer";

interface InventoryBreakdown {
  onHand: number;
  reserved: number;
  available: number;
  safetyBuffer: number;
  sellableByChannel: Record<string, number>;
}

interface ProductListRow {
  id: string;
  sku: string;
  title: string;
  sourceChannel: string;
  status: string;
  images: string[];
  priceJpy: number;
  costJpy: number | null;
  ebayListingStatus: string | null;
  ebayListingError: string | null;
  inventory: InventoryBreakdown | null;
  aiDraftCount: number;
  updatedAt: string;
}

interface ProductListResponse {
  products: ProductListRow[];
  total: number;
  kpi: { total: number; published: number; draft: number; soldOut: number; needsAttention: number };
}

const STATUS_LABEL: Record<string, string> = {
  draft: "取込済み",
  ai_generated: "下書き",
  active: "公開中",
  sold_out: "売り切れ",
  archived: "アーカイブ",
};

const EBAY_STATUS_LABEL: Record<string, string> = {
  pending: "下書き",
  pending_approval: "承認待ち",
  published: "公開中",
  update_pending: "更新中",
  error: "エラー(要修正)",
  delisted: "終了",
};

const EBAY_STATUS_TONE: Record<string, "neutral" | "ok" | "warn" | "error"> = {
  pending: "warn",
  pending_approval: "warn",
  published: "ok",
  update_pending: "warn",
  error: "error",
  delisted: "neutral",
};

const updateRefused = (r: { ebayListingStatus: string | null; ebayListingError: string | null }) =>
  ebayUpdateRefused({ status: r.ebayListingStatus, lastError: r.ebayListingError });

function formatJpy(value: number): string {
  return `¥${value.toLocaleString()}`;
}

function ProductsPageInner() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  // Lets other pages deep-link into a pre-filtered view (e.g. the dashboard's "AI出品下書き"
  // alert links to /products?status=ai_generated) instead of landing on the unfiltered table.
  const searchParams = useSearchParams();
  const [data, setData] = useState<ProductListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState(() => searchParams.get("status") ?? "");
  const [channel, setChannel] = useState(() => searchParams.get("channel") ?? "");
  const [syncStatus, setSyncStatus] = useState(() => searchParams.get("syncStatus") ?? "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<string | null>(null);
  // Whether this shop's plan can go past eBay's free listings (the free plan cannot).
  const [ebayFeeMatters, setEbayFeeMatters] = useState(false);
  useEffect(() => {
    if (!ready) return;
    apiGet<{ ebayListings?: { planCanExceed: boolean } }>("/admin/usage")
      .then((u) => setEbayFeeMatters(Boolean(u.ebayListings?.planCanExceed)))
      .catch(() => setEbayFeeMatters(true));
  }, [ready]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const params = new URLSearchParams({ view: "catalog", limit: String(pageSize), offset: String((page - 1) * pageSize) });
      if (query.trim()) params.set("q", query.trim());
      if (status) params.set("status", status);
      if (channel) params.set("channel", channel);
      if (syncStatus) params.set("syncStatus", syncStatus);
      const res = await apiGet<ProductListResponse>(`/admin/products/list?${params.toString()}`);
      setData(res);
    } catch (err) {
      setLoadError(true);
      notify(`商品一覧の取得に失敗しました: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, query, status, channel, syncStatus, notify]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  // Any filter/search change re-queries from page 1 -- staying on e.g. page 5 of a filter
  // that now has 2 matching pages would just show an empty page.
  useEffect(() => {
    setPage(1);
  }, [query, status, channel, syncStatus, pageSize]);

  const rows = data?.products ?? [];
  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const allOnPageSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  function toggleAll(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of rows) {
        if (checked) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
  }

  function toggleOne(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  // Real action, looped client-side over the existing single-product endpoint -- there is no
  // dedicated bulk-approve API. Only attempted for rows that actually have a non-published
  // eBay listing to approve; others are silently skipped rather than sent to an endpoint that
  // would just 404/409 them. An ended listing is not waiting for approval either: it goes back
  // on eBay one by one, from the product's own page.
  async function bulkApprove() {
    const { ready: targets, look } = splitForApproval(rows.filter((r) => selected.has(r.id)));
    const left = lookFirstJa(look.length);
    if (targets.length === 0) {
      notify(left || "選んだ商品の中に、承認を待っているものがありません。");
      return;
    }
    const names = targets.slice(0, 5).map((t) => `・${t.title}`).join("\n") + (targets.length > 5 ? `\nほか${targets.length - 5}件` : "");
    const feeNote = ebayFeeMatters ? `\n\n${EBAY_INSERTION_FEE_NOTICE}` : "";
    if (!window.confirm(`${targets.length}件を eBay に出します。よろしいですか？\n\n${names}\n\n英語の文と価格は、「確認待ち」で1件ずつ見られます。${left ? `\n${left}` : ""}${feeNote}`)) return;
    setBulkRunning(true);
    let succeeded = 0;
    let failed = 0;
    let firstReason: string | null = null;
    for (const t of targets) {
      try {
        await apiPost(`/admin/products/${t.id}/approve-ebay-listing`, {});
        succeeded++;
      } catch (err) {
        failed++;
        firstReason ??= apiErrorText(err);
      }
    }
    setBulkRunning(false);
    setSelected(new Set());
    notify(failed > 0 ? `${succeeded}件承認しました(${failed}件失敗: ${firstReason})。` : `${succeeded}件承認しました。`);
    void load();
  }

  // 途中から一括で連携: put the selected products on the site they are not on yet. Each product
  // is sent one at a time (the server does BASE's photos in steps and says when to carry on).
  async function bulkCrossList(channel: "base" | "ebay") {
    const chosen = rows.filter((r) => selected.has(r.id));
    const targets =
      channel === "ebay"
        ? chosen.filter((r) => r.sourceChannel === "base" && r.ebayListingStatus !== "published")
        : chosen.filter((r) => r.sourceChannel === "ebay" && r.sku.startsWith("app-"));
    if (targets.length === 0) {
      notify(
        channel === "ebay"
          ? "選んだ商品の中に、eBay にまだ出ていない BASE の商品がありません。"
          : "選んだ商品の中に、BASE に出せる商品がありません(このサービスで eBay だけに出品した商品が対象です)。",
      );
      return;
    }
    const label = channel === "ebay" ? "eBay" : "BASE";
    const feeNote = channel === "ebay" && ebayFeeMatters ? `\n\n${EBAY_INSERTION_FEE_NOTICE}` : "";
    if (!window.confirm(`${targets.length}件を ${label} にも出品します。よろしいですか？${feeNote}`)) return;
    setBulkRunning(true);
    const counts: Record<string, number> = {};
    const failures: string[] = [];
    for (const [i, t] of targets.entries()) {
      setBulkProgress(`${label} に出品中 ${i + 1}/${targets.length}`);
      try {
        let res: { status: string };
        let rounds = 0;
        do {
          res = await apiPost<{ status: string }>(`/admin/products/${t.id}/cross-list`, { channel });
          rounds += 1;
        } while (res.status === "continuing" && rounds < 20);
        counts[res.status] = (counts[res.status] ?? 0) + 1;
      } catch (err) {
        failures.push(`${t.title}: ${(err as Error).message}`);
      }
    }
    setBulkRunning(false);
    setBulkProgress(null);
    setSelected(new Set());
    const parts = [
      counts.published ? `${label} に出品済み ${counts.published}件` : null,
      counts.drafting ? `eBay の出品文を作成中 ${counts.drafting}件(数分後に「承認待ち」になったら承認してください)` : null,
      counts.ready ? `承認待ち ${counts.ready}件(「選んだ商品を承認して eBay に出す」で出品できます)` : null,
      counts.held ? `確認が必要 ${counts.held}件(商品ページで足りない情報を入れてください)` : null,
      counts.continuing ? `途中 ${counts.continuing}件(もう一度実行すると続きから出品します)` : null,
      failures.length ? `出品できなかった ${failures.length}件 — ${failures.slice(0, 3).join(" / ")}` : null,
    ].filter((p): p is string => p !== null);
    notify(parts.join("。"));
    void load();
  }

  const selectedCount = selected.size;

  return (
    <>
      <Topbar searchPlaceholder="商品名・SKU・説明文で検索..." />
      <div className="page page-wide">
        <PageHeader
          title="商品"
          lead="BASE と eBay の商品です。片方にしか出ていない商品は、選んで「一括操作」からもう片方にも出品できます。"
          actions={
            <>
              <Link href="/products/new" className="button">
                出品する
              </Link>
              <Link href="/products/select/" className="button secondary">
                取り込む商品を選ぶ
              </Link>
              <Link href="/products/link-existing" className="button secondary">
                すでにeBayにある商品とつなぐ
              </Link>
            </>
          }
        />

        {!ready || (loading && !data) ? (
          <SkeletonRows count={4} />
        ) : loadError ? (
          <div className="table-wrapper">
            <EmptyState>
              読み込みに失敗しました。
              <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={() => void load()}>
                再試行
              </button>
            </EmptyState>
          </div>
        ) : (
          data && (
            <>
              <div className="kpi-grid">
                <KpiCard icon={BoxIcon} color="blue" value={data.kpi.total.toLocaleString()} label="総商品数" />
                <KpiCard icon={TagIcon} color="green" value={data.kpi.published.toLocaleString()} label="出品済み" />
                <KpiCard icon={FileIcon} color="purple" value={data.kpi.draft.toLocaleString()} label="下書き" />
                <KpiCard icon={CartIcon} color="orange" value={data.kpi.soldOut.toLocaleString()} label="売り切れ" />
                <KpiCard
                  icon={AlertIcon}
                  color={data.kpi.needsAttention > 0 ? "red" : "green"}
                  value={data.kpi.needsAttention.toLocaleString()}
                  label="要修正"
                  href="/sync-errors"
                />
              </div>

              <div className="products-filter-bar">
                <label className="products-search">
                  <input type="text" placeholder="商品名・SKUで検索..." value={query} onChange={(e) => setQuery(e.target.value)} />
                </label>
                <Select label="販売チャネル" value={channel} onChange={setChannel}>
                  <option value="">すべて</option>
                  <option value="base">BASE</option>
                  <option value="ebay">eBay</option>
                </Select>
                <Select label="ステータス" value={status} onChange={setStatus}>
                  <option value="">すべて</option>
                  {Object.entries(STATUS_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
                <Select label="同期ステータス" value={syncStatus} onChange={setSyncStatus}>
                  <option value="">すべて</option>
                  {Object.entries(EBAY_STATUS_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
                <div className="products-bulk-bar">
                  <span>{bulkProgress ?? `選択した${selectedCount}件`}</span>
                  <DropdownMenu
                    label="一括操作"
                    trigger={
                      <span className="secondary products-bulk-trigger" data-disabled={selectedCount === 0}>
                        一括操作
                      </span>
                    }
                  >
                    <button type="button" className="dropdown-menu-item" disabled={selectedCount === 0 || bulkRunning} onClick={bulkApprove}>
                      {bulkRunning ? "承認中..." : "選んだ商品を承認して eBay に出す"}
                    </button>
                    <button type="button" className="dropdown-menu-item" disabled={selectedCount === 0 || bulkRunning} onClick={() => void bulkCrossList("ebay")}>
                      選択した BASE の商品を eBay にも出品
                    </button>
                    <button type="button" className="dropdown-menu-item" disabled={selectedCount === 0 || bulkRunning} onClick={() => void bulkCrossList("base")}>
                      選択した eBay の商品を BASE にも出品
                    </button>
                  </DropdownMenu>
                </div>
              </div>

              {rows.length === 0 ? (
                <div className="table-wrapper">
                  <EmptyState>該当する商品がありません。</EmptyState>
                </div>
              ) : (
                <div className="table-wrapper">
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: "2rem" }}>
                          <Checkbox checked={allOnPageSelected} onChange={toggleAll} label="このページの商品をすべて選択" labelHidden />
                        </th>
                        <th>商品</th>
                        <th>SKU</th>
                        <th>元チャネル</th>
                        <th>価格</th>
                        <th>原価</th>
                        <th>在庫</th>
                        <th>eBay公開状況</th>
                        <th>出品文</th>
                        <th>最終更新</th>
                        <th aria-label="アクション" />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.id} className="products-table-row" onClick={() => setPreviewId(r.id)}>
                          <td onClick={(e) => e.stopPropagation()}>
                            <Checkbox checked={selected.has(r.id)} onChange={(c) => toggleOne(r.id, c)} label={`${r.title}を選択`} labelHidden />
                          </td>
                          <td>
                            <div className="products-table-title-cell">
                              {r.images[0] ? (
                                <img src={r.images[0]} alt="" className="products-table-thumb" />
                              ) : (
                                <div className="products-table-thumb products-table-thumb-empty" aria-hidden="true" />
                              )}
                              <span>{r.title}</span>
                            </div>
                          </td>
                          <td>{r.sku}</td>
                          <td>
                            <Badge tone="neutral">{r.sku.startsWith("app-") ? "このサービス" : productOriginLabel(r)}</Badge>
                          </td>
                          <td>{formatJpy(r.priceJpy)}</td>
                          <td>{r.costJpy != null ? formatJpy(r.costJpy) : "—"}</td>
                          <td>{r.inventory ? r.inventory.available.toLocaleString() : "—"}</td>
                          <td>
                            {r.ebayListingStatus ? (
                              <Badge
                                tone={updateRefused(r) ? "error" : (EBAY_STATUS_TONE[r.ebayListingStatus] ?? "neutral")}
                                title={r.ebayListingStatus === "error" || updateRefused(r) ? (r.ebayListingError ?? undefined) : undefined}
                              >
                                {updateRefused(r) ? "公開中(変更が未反映)" : (EBAY_STATUS_LABEL[r.ebayListingStatus] ?? r.ebayListingStatus)}
                              </Badge>
                            ) : (
                              <Badge tone="neutral">未出品</Badge>
                            )}
                          </td>
                          <td>{r.aiDraftCount > 0 ? `下書きあり(${r.aiDraftCount}件)` : "—"}</td>
                          <td style={{ whiteSpace: "nowrap", color: "var(--fg-subtle)", fontSize: "0.8rem" }}>{relativeTime(r.updatedAt)}</td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <DropdownMenu label={`${r.title}のアクション`} trigger={<MoreIcon />}>
                              <button type="button" className="dropdown-menu-item" onClick={() => setPreviewId(r.id)}>
                                プレビュー
                              </button>
                              <Link href={`/products/detail?id=${r.id}`} className="dropdown-menu-item">
                                詳細を編集
                              </Link>
                            </DropdownMenu>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <Pagination page={page} totalPages={totalPages} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={setPageSize} totalCount={data.total} />
            </>
          )
        )}
      </div>
      <ProductPreviewDrawer productId={previewId} onClose={() => setPreviewId(null)} />
    </>
  );
}

export default function ProductsPage() {
  return (
    <Suspense fallback={<SkeletonRows count={4} />}>
      <ProductsPageInner />
    </Suspense>
  );
}
