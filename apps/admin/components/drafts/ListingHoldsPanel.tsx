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
  ebayCategoryId?: string | null;
  /** What the merchant already entered for this product (kept across BASE imports). */
  merchantAspects?: Record<string, string>;
  /** eBay's own choices per missing aspect; empty values = free text (or not cached yet). */
  aspectOptions?: AspectOption[];
  reason: "needs_merchant" | "ai_unavailable" | "ai_failed" | string;
  updatedAt: string;
}

export interface AspectOption {
  name: string;
  selectionOnly: boolean;
  values: string[];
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

  async function saveAspects(productId: string, aspects: Record<string, string>) {
    setRetrying(productId);
    try {
      await apiPost(`/admin/products/${productId}/aspects`, { aspects });
      onNotify("項目を保存して再判定を受け付けました。数分で結果が反映されます。");
      await load();
    } catch (err) {
      onNotify(`保存に失敗しました: ${(err as Error).message}`);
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
            {h.missingAspects.length > 0 ? (
              <AspectForm hold={h} busy={retrying === h.productId} onSave={(aspects) => void saveAspects(h.productId, aspects)} />
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * eBay requires these item specifics for the category and the BASE text does not name them.
 * The merchant answers once per product; a selection-only aspect only offers eBay's own list.
 */
function AspectForm({ hold, busy, onSave }: { hold: ListingHold; busy: boolean; onSave: (aspects: Record<string, string>) => void }) {
  const options: AspectOption[] = hold.aspectOptions ?? hold.missingAspects.map((name) => ({ name, selectionOnly: false, values: [] }));
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(options.map((o) => [o.name, hold.merchantAspects?.[o.name] ?? ""])),
  );
  const filled = options.some((o) => (values[o.name] ?? "").trim() !== "");
  return (
    <form
      style={{ marginTop: "0.5rem", display: "grid", gap: "0.4rem", fontSize: "0.85rem" }}
      onSubmit={(e) => {
        e.preventDefault();
        onSave(Object.fromEntries(options.map((o) => [o.name, (values[o.name] ?? "").trim()]).filter(([, v]) => v !== "")));
      }}
    >
      <div style={{ opacity: 0.75 }}>eBayの必須項目です。分かる項目を入力してください(英語・eBayの選択肢から)。</div>
      {options.map((o) => {
        const id = `aspect-${hold.productId}-${o.name}`;
        const listId = `${id}-list`;
        return (
          <label key={o.name} htmlFor={id} style={{ display: "grid", gridTemplateColumns: "9rem 1fr", gap: "0.5rem", alignItems: "center" }}>
            <span>{o.name}</span>
            {o.selectionOnly && o.values.length > 0 ? (
              <select id={id} value={values[o.name] ?? ""} onChange={(e) => setValues({ ...values, [o.name]: e.target.value })}>
                <option value="">選択してください</option>
                {o.values.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  id={id}
                  maxLength={65}
                  list={o.values.length > 0 ? listId : undefined}
                  value={values[o.name] ?? ""}
                  onChange={(e) => setValues({ ...values, [o.name]: e.target.value })}
                />
                {o.values.length > 0 ? (
                  <datalist id={listId}>
                    {o.values.map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                ) : null}
              </>
            )}
          </label>
        );
      })}
      <div>
        <button type="submit" disabled={busy || !filled}>
          {busy ? "保存中..." : "保存して再判定"}
        </button>
      </div>
    </form>
  );
}
