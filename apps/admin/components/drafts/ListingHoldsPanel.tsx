"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/api-client";
import { Card } from "@/components/ui/Card";

/** One product the V14.4 rule engine could not list and AI did not complete. */
export interface ListingHold {
  productId: string;
  sku: string;
  title: string;
  gaps: string[];
  gapLabels: string[];
  missingAspects: string[];
  reason: "needs_merchant" | "ai_unavailable" | "ai_failed" | string;
  updatedAt: string;
}

const REASON_LABELS: Record<string, string> = {
  needs_merchant: "BASEの商品情報の追記が必要です",
  ai_unavailable: "AIで補える内容ですが、AIキーが未設定です",
  ai_failed: "AIでも補えませんでした",
};

/**
 * 確認待ち: products not listed because a required fact is missing. Nothing here is ever
 * published by guesswork -- the merchant fixes BASE (the next import re-evaluates it) or
 * asks for a re-evaluation once the cause is gone.
 */
export function ListingHoldsPanel({ onNotify }: { onNotify: (message: string) => void }) {
  const [holds, setHolds] = useState<ListingHold[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setHolds((await apiGet<{ holds: ListingHold[] }>("/admin/listing-holds")).holds);
    } catch (err) {
      onNotify(`確認待ち一覧の取得に失敗しました: ${(err as Error).message}`);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function retry(productId: string) {
    setRetrying(productId);
    try {
      await apiPost(`/admin/listing-holds/${productId}/retry`, {});
      onNotify("再判定を受け付けました。数分で結果が反映されます。");
    } catch (err) {
      onNotify(`再判定に失敗しました: ${(err as Error).message}`);
    } finally {
      setRetrying(null);
    }
  }

  if (holds.length === 0) return null;
  return (
    <Card>
      <div className="section-eyebrow">確認待ち({holds.length}件)</div>
      <p style={{ fontSize: "0.85rem", marginBottom: "0.75rem" }}>
        必要な情報が揃っていないため出品していない商品です。推測では補いません。BASEの商品情報を修正すると自動で再判定されます。
      </p>
      <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "0.75rem" }}>
        {holds.map((h) => (
          <li key={h.productId} style={{ borderTop: "1px solid var(--border, #e5e7eb)", paddingTop: "0.75rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "baseline" }}>
              <strong>{h.title}</strong>
              <button type="button" className="secondary" disabled={retrying === h.productId} onClick={() => void retry(h.productId)}>
                {retrying === h.productId ? "受付中..." : "再判定"}
              </button>
            </div>
            <div style={{ fontSize: "0.8rem", opacity: 0.75 }}>
              {h.sku} ・ {REASON_LABELS[h.reason] ?? h.reason}
            </div>
            <ul style={{ fontSize: "0.85rem", margin: "0.25rem 0 0 1.25rem" }}>
              {h.gapLabels.map((label, i) => (
                <li key={h.gaps[i] ?? label}>
                  {label}
                  {h.gaps[i] === "missing_required_aspects" && h.missingAspects.length > 0 ? `: ${h.missingAspects.join(", ")}` : ""}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}
