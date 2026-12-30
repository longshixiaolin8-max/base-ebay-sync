"use client";

import Link from "next/link";
import { productOriginLabel } from "@/lib/channel-status";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost, apiErrorText } from "@/lib/api-client";
import { EBAY_INSERTION_FEE_NOTICE } from "@ai-ec/core/ebay-fee-preset";
import { relativeTime } from "@/lib/format";
import { BASE_FILTER_LABEL, baseBadge, type CatalogViews, chosenProducts, ebayBadge, EBAY_FILTER_LABEL, emptyListJa, oldBaseStateJa, PRODUCT_STATUS_LABEL, productTabs } from "@/lib/product-list";
import { putAwayQuestion, putAwayResult, stopsPuttingAway, toPutAway } from "@/lib/gone-from-base";
import { useIsPhone } from "@/lib/use-is-phone";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { MoreIcon } from "@/components/icons";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { Checkbox } from "@/components/ui/Checkbox";
import { Pagination } from "@/components/ui/Pagination";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { lookFirstJa, splitForApproval } from "@/lib/bulk-approval";
import { Fold } from "@/components/drafts/Fold";
import { PhoneProductList } from "@/components/products/PhoneProductList";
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
  baseListingState: string | null;
  ebayListingStatus: string | null;
  ebayListingError: string | null;
  inventory: InventoryBreakdown | null;
  aiDraftCount: number;
  updatedAt: string;
}

interface ProductListResponse {
  products: ProductListRow[];
  total: number;
  kpi: { total: number };
  /** How many products each tab holds, whatever is searched. */
  views: CatalogViews;
  base?: { connected: boolean; unreadSince: string | null };
}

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
  const [baseStatus, setBaseStatus] = useState(() => searchParams.get("baseStatus") ?? "");
  const [tab, setTab] = useState(() => searchParams.get("tab") ?? "");
  const [selected, setSelected] = useState<Map<string, ProductListRow>>(new Map());
  // On a phone the boxes show only while choosing several.
  const [choosing, setChoosing] = useState(false);
  const isPhone = useIsPhone();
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

  // Tabs are pressed one after another: only the newest question's answer is shown.
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    setLoading(true);
    setLoadError(false);
    try {
      const params = new URLSearchParams({ view: "catalog", limit: String(pageSize), offset: String((page - 1) * pageSize) });
      if (query.trim()) params.set("q", query.trim());
      if (status) params.set("status", status);
      if (channel) params.set("channel", channel);
      if (syncStatus) params.set("syncStatus", syncStatus);
      if (baseStatus) params.set("baseStatus", baseStatus);
      if (tab) params.set("tab", tab);
      const res = await apiGet<ProductListResponse>(`/admin/products/list?${params.toString()}`);
      if (mine === asked.current) setData(res);
    } catch (err) {
      if (mine !== asked.current) return;
      setLoadError(true);
      notify(`商品一覧を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [page, pageSize, query, status, channel, syncStatus, baseStatus, tab, notify]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  // Any filter/search change re-queries from page 1 -- staying on e.g. page 5 of a filter
  // that now has 2 matching pages would just show an empty page.
  useEffect(() => {
    setPage(1);
  }, [query, status, channel, syncStatus, baseStatus, tab, pageSize]);

  const rows = data?.products ?? [];
  const totalPages = data ? Math.max(1, Math.ceil(data.total / pageSize)) : 1;
  const allOnPageSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  function toggleAll(checked: boolean) {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const r of rows) {
        if (checked) next.set(r.id, r);
        else next.delete(r.id);
      }
      return next;
    });
  }

  function toggleOne(id: string, checked: boolean) {
    const row = rows.find((r) => r.id === id);
    setSelected((prev) => {
      const next = new Map(prev);
      if (checked && row) next.set(id, row);
      else next.delete(id);
      return next;
    });
  }

  function clearSelection() {
    setSelected(new Map());
    setChoosing(false);
  }

  // Real action, looped client-side over the existing single-product endpoint -- there is no
  // dedicated bulk-approve API. Only attempted for rows that actually have a non-published
  // eBay listing to approve; others are silently skipped rather than sent to an endpoint that
  // would just 404/409 them. An ended listing is not waiting for approval either: it goes back
  // on eBay one by one, from the product's own page.
  async function bulkApprove() {
    const { ready: targets, look } = splitForApproval(chosenProducts(selected, rows));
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
    clearSelection();
    notify(failed > 0 ? `${succeeded}件承認しました(${failed}件失敗: ${firstReason})。` : `${succeeded}件承認しました。`);
    void load();
  }

  // 途中から一括で連携: put the selected products on the site they are not on yet. Each product
  // is sent one at a time (the server does BASE's photos in steps and says when to carry on).
  async function bulkCrossList(channel: "base" | "ebay") {
    const chosen = chosenProducts(selected, rows);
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
        failures.push(`${t.title}: ${apiErrorText(err)}`);
      }
    }
    setBulkRunning(false);
    setBulkProgress(null);
    clearSelection();
    const parts = [
      counts.published ? `${label} に出品済み ${counts.published}件` : null,
      counts.drafting ? `eBay の出品文を作成中 ${counts.drafting}件(数分後に「確認待ち」に出たら承認してください)` : null,
      counts.ready ? `確認待ち ${counts.ready}件(「選んだ商品を承認して eBay に出す」で出品できます)` : null,
      counts.held ? `確認が必要 ${counts.held}件(商品ページで足りない情報を入れてください)` : null,
      counts.continuing ? `途中 ${counts.continuing}件(もう一度実行すると続きから出品します)` : null,
      failures.length ? `出品できなかった ${failures.length}件 — ${failures.slice(0, 3).join(" / ")}` : null,
    ].filter((p): p is string => p !== null);
    notify(parts.join("。"));
    void load();
  }

  // Products deleted on BASE: each is asked about on BASE again by the server, one at a time.
  async function bulkPutAway() {
    const targets = toPutAway(chosenProducts(selected, rows));
    if (targets.length === 0) {
      notify("選んだ商品の中に、BASE に見つからない商品がありません。");
      return;
    }
    if (!window.confirm(putAwayQuestion(targets.map((t) => t.title)))) return;
    setBulkRunning(true);
    let done = 0;
    let left = 0;
    const refused: string[] = [];
    for (const [i, t] of targets.entries()) {
      setBulkProgress(`片づけています ${i + 1}/${targets.length}`);
      try {
        await apiPost(`/admin/products/${t.id}/put-away`, {});
        done++;
      } catch (err) {
        refused.push(`${t.title}: ${apiErrorText(err)}`);
        if (stopsPuttingAway(err)) {
          left = targets.length - i - 1;
          break;
        }
      }
    }
    setBulkRunning(false);
    setBulkProgress(null);
    clearSelection();
    notify(putAwayResult(done, refused, left), refused.length === 0 ? "success" : undefined);
    void load();
  }

  const oldBase = oldBaseStateJa(data?.base, rows);
  const selectedCount = selected.size;
  const none = selectedCount === 0 || bulkRunning;
  const searchBox = (
    <label className="products-search">
      <input type="text" placeholder="商品名・商品番号で検索" aria-label="商品名・商品番号で検索" value={query} onChange={(e) => setQuery(e.target.value)} />
    </label>
  );
  const filters = (
    <>
      <Select label="BASE の状態" value={baseStatus} onChange={setBaseStatus}>
        <option value="">すべて</option>
        {Object.entries(BASE_FILTER_LABEL).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      <Select label="eBay の状態" value={syncStatus} onChange={setSyncStatus}>
        <option value="">すべて</option>
        {Object.entries(EBAY_FILTER_LABEL).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      <Select label="準備の進みぐあい" value={status} onChange={setStatus}>
        <option value="">すべて</option>
        {Object.entries(PRODUCT_STATUS_LABEL).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      <Select label="最初に登録したサイト" value={channel} onChange={setChannel}>
        <option value="">すべて</option>
        <option value="base">BASE</option>
        <option value="ebay">eBay</option>
      </Select>
    </>
  );
  const bulkBar = (
    <div className="products-bulk-bar">
      <span>{bulkProgress ?? `${selectedCount}件を選択中`}</span>
      {isPhone && !bulkRunning && !allOnPageSelected && (
        <button type="button" className="secondary" onClick={() => toggleAll(true)}>
          このページを全部選ぶ
        </button>
      )}
      {(selectedCount > 0 || choosing) && !bulkRunning && (
        <button type="button" className="secondary" onClick={clearSelection}>
          選ぶのをやめる
        </button>
      )}
      <DropdownMenu
        label="一括操作"
        trigger={
          <span className="secondary products-bulk-trigger" data-disabled={selectedCount === 0}>
            一括操作
          </span>
        }
      >
        <button type="button" className="dropdown-menu-item" disabled={none} onClick={bulkApprove}>
          {bulkRunning ? "承認中..." : "選んだ商品を承認して eBay に出す"}
        </button>
        <button type="button" className="dropdown-menu-item" disabled={none} onClick={() => void bulkCrossList("ebay")}>
          選んだ BASE の商品を eBay にも出品
        </button>
        <button type="button" className="dropdown-menu-item" disabled={none} onClick={() => void bulkCrossList("base")}>
          選んだ eBay の商品を BASE にも出品
        </button>
        {(data?.views.gone ?? 0) > 0 && (
          <button type="button" className="dropdown-menu-item" disabled={none} onClick={() => void bulkPutAway()}>
            BASE に見つからない商品を片づける
          </button>
        )}
      </DropdownMenu>
    </div>
  );

  const tabs = data && <Tabs tabs={productTabs(data.kpi.total, data.views, tab)} active={tab} onChange={setTab} />;

  return (
    <>
      <Topbar />
      <div className="page page-wide">
        <PageHeader
          title="商品"
          lead={
            isPhone
              ? "商品をタップすると、くわしい内容が見られます。"
              : "BASE と eBay の商品です。片方にしか出ていない商品は、選んで「一括操作」からもう片方にも出品できます。"
          }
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
            <LoadFailed onRetry={() => void load()} />
          </div>
        ) : (
          data && (
            <>
              {tabs}

              {isPhone ? (
                <div className="products-phone-bar">
                  {searchBox}
                  <Fold title="しぼり込み" open={Boolean(status || channel || syncStatus || baseStatus)}>
                    <div className="products-phone-filters">{filters}</div>
                  </Fold>
                  {choosing || selectedCount > 0 ? (
                    bulkBar
                  ) : (
                    <button type="button" className="secondary" onClick={() => setChoosing(true)} disabled={rows.length === 0}>
                      まとめて選ぶ
                    </button>
                  )}
                </div>
              ) : (
                <div className="products-filter-bar">
                  {searchBox}
                  {filters}
                  {bulkBar}
                </div>
              )}

              {oldBase && (
                <p className="settings-disabled-note" role="status">
                  <span>
                    {oldBase}{" "}
                    {data.base?.connected ? <Link href="/channel-sync">「同期の状況」で確かめる</Link> : <Link href="/onboarding">「BASE・eBayの接続」でつなぐ</Link>}
                  </span>
                </p>
              )}
              {tab === "gone" && rows.length > 0 && (
                <p className="settings-disabled-note">
                  <span>
                    BASE で削除したか、BASE の別のお店につなぎ替えた商品です。もう扱わない商品は、選んで「一括操作」の「BASE に見つからない商品を片づける」を押すと、プランで扱える商品の数に空きができます。
                  </span>
                </p>
              )}
              <div className="products-list" aria-busy={loading}>
              {rows.length === 0 ? (
                <div className="table-wrapper">
                  <EmptyState>{emptyListJa(tab, Boolean(query.trim() || status || channel || syncStatus || baseStatus))}</EmptyState>
                </div>
              ) : isPhone ? (
                <PhoneProductList products={rows} chosen={choosing || selectedCount > 0 ? selected : null} onOpen={setPreviewId} onChoose={toggleOne} />
              ) : (
                <div className="table-wrapper">
                  <table className="fit-table">
                    <thead>
                      <tr>
                        <th style={{ width: "2rem" }}>
                          <Checkbox checked={allOnPageSelected} onChange={toggleAll} label="このページの商品をすべて選択" labelHidden />
                        </th>
                        <th>商品</th>
                        <th>価格</th>
                        <th>在庫</th>
                        <th>BASE の状態</th>
                        <th>eBay の状態</th>
                        <th>英語の出品文</th>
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
                              <div>
                                {r.title}
                                <div className="inventory-detail-meta">
                                  <span className="fit-table-number">{r.sku}</span>{" "}
                                  <span className="fit-table-number">{r.sku.startsWith("app-") ? "このサービスで登録" : `${productOriginLabel(r)} で登録`}</span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="fit-table-number">
                            {formatJpy(r.priceJpy)}
                            <div className="job-queue-sku">仕入れ値 {r.costJpy != null ? formatJpy(r.costJpy) : "まだ"}</div>
                          </td>
                          <td>{r.inventory ? r.inventory.available.toLocaleString() : "—"}</td>
                          <td>
                            <Badge tone={baseBadge(r.baseListingState).tone}>{baseBadge(r.baseListingState).label}</Badge>
                          </td>
                          <td>
                            <Badge tone={ebayBadge(r).tone} title={ebayBadge(r).why}>
                              {ebayBadge(r).label}
                            </Badge>
                            {ebayBadge(r).why && <span className="products-why">{ebayBadge(r).why}</span>}
                          </td>
                          <td>{r.aiDraftCount > 0 ? "あり" : "まだ"}</td>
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

              </div>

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
