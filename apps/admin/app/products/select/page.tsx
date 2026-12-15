"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPatch, apiPost } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { SkeletonRows, EmptyState } from "@/components/Skeleton";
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
  total: number;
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

  const load = useCallback(() => {
    apiGet<CandidatesResponse>("/admin/product-candidates")
      .then(setData)
      .catch((err) => notify(`候補の取得に失敗しました: ${(err as Error).message}`));
  }, [notify]);

  useEffect(() => {
    if (ready) load();
  }, [ready, load]);

  async function pin(c: Candidate, pinned: boolean) {
    setBusy(true);
    try {
      await apiPost(`/admin/product-candidates/${encodeURIComponent(c.sku)}/pin`, { pinned });
      load();
    } catch (err) {
      notify(`変更できませんでした: ${(err as Error).message}`);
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
      notify(`変更できませんでした: ${(err as Error).message}`);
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

        {!data ? (
          <SkeletonRows count={4} />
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

            {data.candidates.length === 0 ? (
              <EmptyState>
                取り込まれていないBASE商品はまだありません。商品枠が埋まると、ここに残りの商品が表示されます。
                <Link href="/products/">商品マスターへ</Link>
              </EmptyState>
            ) : (
              <div className="table-wrapper">
                <table>
                  <thead>
                    <tr>
                      <th></th>
                      <th>商品</th>
                      <th>価格</th>
                      <th>在庫</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.candidates.map((c) => (
                      <tr key={c.sku}>
                        <td style={{ width: 56 }}>
                          {c.imageUrl ? <img src={c.imageUrl} alt="" width={48} height={48} style={{ objectFit: "cover" }} /> : null}
                        </td>
                        <td>{c.title}</td>
                        <td>¥{c.priceJpy.toLocaleString()}</td>
                        <td>{c.quantity}</td>
                        <td>
                          {c.pinnedAt ? (
                            <button type="button" className="secondary" disabled={busy} onClick={() => pin(c, false)}>
                              選択を外す
                            </button>
                          ) : (
                            <button type="button" disabled={busy} onClick={() => pin(c, true)}>
                              取り込む
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.total > data.candidates.length && (
                  <p className="inventory-detail-hint">ほか {data.total - data.candidates.length}件（選択済み・最近確認した順に表示）</p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
