"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet, apiPatch, apiPost } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";

interface Candidate {
  sku: string;
  externalId: string;
  title: string;
  priceJpy: number;
  imageUrl: string | null;
  quantity: number;
  pinnedAt: string | null;
  lastSeenAt: string;
}

interface CandidatesResponse {
  candidates: Candidate[];
  /** All that wait, and how many of them match what was typed. */
  total: number;
  found: number;
  pinned: number;
  slots: { used: number; limit: number; free: number };
  selectionMode: boolean;
}

/**
 * V17 取り込む商品を選ぶ: which BASE products use the plan's product slots (e.g. the free
 * plan's 20). Products BASE lists but that are not imported appear here; picked ones are
 * imported first on the next BASE check (about every 15 minutes) while a slot is free.
 */
export default function SelectProductsPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [data, setData] = useState<CandidatesResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const [query, setQuery] = useState("");
  const latest = useRef(0);

  const load = useCallback(() => {
    const mine = ++latest.current;
    const typed = query.trim();
    apiGet<CandidatesResponse>(`/admin/product-candidates${typed ? `?q=${encodeURIComponent(typed)}` : ""}`)
      // An older answer must not replace the one for what is typed now.
      .then((r) => {
        if (mine !== latest.current) return;
        setData(r);
        setFailed(false);
      })
      .catch((err) => {
        if (mine !== latest.current) return;
        setFailed(true);
        notify(`候補を読み込めませんでした: ${apiErrorText(err)}`);
      });
  }, [notify, query]);

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(load, query ? 300 : 0);
    return () => clearTimeout(t);
  }, [ready, load, query]);

  async function pin(c: Candidate, pinned: boolean) {
    setBusy(true);
    try {
      await apiPost(`/admin/product-candidates/${encodeURIComponent(c.sku)}/pin`, { pinned });
      if (pinned) {
        const room = (data?.slots.free ?? 0) > (data?.pinned ?? 0);
        notify(room ? `「${c.title}」を選びました。次の BASE の確認（約15分ごと）で取り込みます。` : `「${c.title}」を選びました。商品枠に空きができたら取り込みます。`);
      }
      load();
    } catch (err) {
      notify(`変更できませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function setMode(enabled: boolean) {
    setBusy(true);
    try {
      await apiPatch("/admin/tenant/product-selection", { enabled });
      load();
    } catch (err) {
      notify(`変更できませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const pinnedCount = data?.pinned ?? 0;
  const overPicked = data ? pinnedCount > data.slots.free : false;

  return (
    <>
      <Topbar />
      <div className="page">
        <h1 style={{ fontSize: "1.2rem" }}>取り込む商品を選ぶ</h1>
        <p className="inventory-detail-hint">
          プランの商品枠（使用中 {data?.slots.used ?? "—"} / {data?.slots.limit ?? "—"}）に入れるBASE商品を選べます。
          選んだ商品は、枠に空きがあれば次回のBASE確認（約15分ごと）で取り込まれます。
          空き枠は、売り切れ商品のアーカイブ、またはまだどこにも出品・販売していない商品の「取り込みを外す」（商品詳細）で作れます。
        </p>

        {!data && !failed ? (
          <SkeletonRows count={4} />
        ) : !data ? (
          <div className="card card-pad">
            <LoadFailed onRetry={load} />
          </div>
        ) : (
          <>
            <div className="card card-pad" style={{ marginBottom: "1rem" }}>
              <label className="ui-checkbox">
                <input type="checkbox" checked={data.selectionMode} disabled={busy} onChange={(e) => setMode(e.target.checked)} />
                選んだ商品だけを取り込む（オフ: BASEの一覧順に自動で取り込み、選んだ商品を優先）
              </label>
              <p className="inventory-detail-hint" style={{ margin: "0.4rem 0 0" }}>
                選択中 {pinnedCount}件 ／ 空き枠 {data.slots.free}件
                {overPicked && "（空き枠より多く選んでいます。空いた順に取り込みます）"}
              </p>
            </div>

            {data.total === 0 ? (
              <EmptyState>
                取り込まれていないBASE商品はまだありません。商品枠が埋まると、ここに残りの商品が表示されます。
                <Link href="/products/">商品の一覧へ</Link>
              </EmptyState>
            ) : (
              <>
                <input
                  type="text"
                  className="inventory-search-input pick-search"
                  placeholder="商品名・商品番号で検索"
                  aria-label="商品名・商品番号で検索"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {failed ? (
                  <LoadFailed onRetry={load} />
                ) : data.candidates.length === 0 ? (
                  <EmptyState>当てはまる商品がありません。言葉を変えて検索してください。</EmptyState>
                ) : (
                  <ul className="review-list">
                    {data.candidates.map((c) => (
                      <li key={c.sku} className="pick-row">
                        {c.imageUrl ? <img src={c.imageUrl} alt="" className="review-list-thumb" /> : <span className="review-list-thumb" aria-hidden="true" />}
                        <span className="review-list-body">
                          <span className="review-list-title">{c.title}</span>
                          <span className="inventory-detail-hint">
                            ¥{c.priceJpy.toLocaleString()}・在庫 {c.quantity}個
                          </span>
                        </span>
                        <button type="button" className={c.pinnedAt ? "secondary" : undefined} disabled={busy} onClick={() => pin(c, !c.pinnedAt)}>
                          {c.pinnedAt ? "選択を外す" : "取り込む"}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {data.found > data.candidates.length && (
                  <p className="inventory-detail-hint">ほかに {data.found - data.candidates.length}件あります。商品名で検索すると見つかります。</p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
