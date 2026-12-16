"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPatch, apiPost } from "@/lib/api-client";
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
  ai_unavailable: "商品情報だけでは決まらない項目があります",
  ai_failed: "AIでも補えませんでした",
};

/** Holds whose only problem is eBay's required item specifics. */
export function aspectOnlyHolds(holds: readonly ListingHold[]): ListingHold[] {
  return holds.filter((h) => h.gaps.length > 0 && h.gaps.every((g) => g === "missing_required_aspects"));
}

/**
 * 確認待ち: products not listed because a required fact is missing. Nothing is filled by
 * guesswork unless the merchant turned on "BASEの情報から推定して埋める" (auto-publish policy
 * `estimateRequiredAspects`, rules only) -- otherwise the merchant fixes BASE (the next
 * import re-evaluates it), enters the item specifics here, or asks for a re-evaluation.
 */
export function ListingHoldsPanel({ onNotify }: { onNotify: (message: string) => void }) {
  const [holds, setHolds] = useState<ListingHold[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [estimateOn, setEstimateOn] = useState<boolean | null>(null);
  const [enabling, setEnabling] = useState(false);

  const load = useCallback(async () => {
    try {
      setHolds((await apiGet<{ holds: ListingHold[] }>("/admin/listing-holds")).holds);
    } catch (err) {
      onNotify(`確認待ち一覧の取得に失敗しました: ${(err as Error).message}`);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
    apiGet<{ policy: { estimateRequiredAspects?: boolean } }>("/admin/tenant/auto-publish")
      .then((r) => setEstimateOn(r.policy.estimateRequiredAspects === true))
      .catch(() => setEstimateOn(null));
  }, [load]);

  /** One click: allow estimates, then re-evaluate every product waiting only on item specifics. */
  async function enableEstimates(targets: ListingHold[]) {
    setEnabling(true);
    try {
      await apiPatch("/admin/tenant/auto-publish", { estimateRequiredAspects: true });
      setEstimateOn(true);
      await Promise.all(targets.map((h) => apiPost(`/admin/listing-holds/${h.productId}/retry`, {})));
      onNotify(`BASEの情報から埋める設定にして、${targets.length}件を再判定しました。数分で結果が反映されます。`);
    } catch (err) {
      onNotify(`設定に失敗しました: ${(err as Error).message}`);
    } finally {
      setEnabling(false);
    }
  }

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
  const aspectHolds = aspectOnlyHolds(holds);
  return (
    <Card>
      <div className="section-eyebrow">確認待ち({holds.length}件)</div>
      <p style={{ fontSize: "0.85rem", marginBottom: "0.75rem" }}>
        必要な情報が揃っていないため出品していない商品です。BASEの商品情報を修正すると自動で再判定されます。
      </p>
      {estimateOn === false && aspectHolds.length > 0 ? (
        <div className="holds-estimate-callout">
          <div>
            <strong>eBayの必須項目を、BASEの商品情報から自動で選べます</strong>
            <p>
              商品名と説明文に一番近いeBayの選択肢を選びます。書かれていない項目は「なし」を選びます（例: 石の記載がなければ「No Stone」）。AIは使いません。あとから設定でオフにできます。
            </p>
          </div>
          <button type="button" disabled={enabling} onClick={() => void enableEstimates(aspectHolds)}>
            {enabling ? "設定中..." : `自動で選んで再判定（${aspectHolds.length}件）`}
          </button>
        </div>
      ) : null}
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
      <div style={{ opacity: 0.75 }}>eBayの必須項目です。自分で選ぶ場合はこちらから(英語・eBayの選択肢から)。</div>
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
