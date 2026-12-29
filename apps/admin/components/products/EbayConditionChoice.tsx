"use client";

import { useState } from "react";
import { ebayConditionLabel, type ConditionCheck } from "@/lib/ai-draft-copy";
import { apiErrorText, apiPost } from "@/lib/api-client";

/** The choice as it was saved, and the English description with its condition line corrected. */
export interface SavedCondition {
  condition: string;
  descriptionHtmlEn?: string;
}

/**
 * Shown before approval when eBay does not take the item's condition in the listing's category:
 * the seller picks one of the conditions it does take. Nothing is picked for them.
 */
export function EbayConditionChoice({
  productId,
  current,
  check,
  onSaved,
}: {
  productId: string;
  current: string;
  check: Exclude<ConditionCheck, { status: "ok" }>;
  onSaved: (saved: SavedCondition) => void;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(condition: string) {
    if (saving) return;
    setSaving(condition);
    setError(null);
    try {
      const saved = await apiPost<SavedCondition>(`/admin/products/${productId}/draft-condition`, { condition });
      onSaved({ condition, descriptionHtmlEn: saved.descriptionHtmlEn });
    } catch (err) {
      setError(`商品の状態を保存できませんでした: ${apiErrorText(err)}`);
    } finally {
      setSaving(null);
    }
  }

  if (check.status === "needs_details") {
    return (
      <div className="auth-error" role="alert">
        このカテゴリ（トレーディングカードなど）では、eBay がカードの状態の細かい項目を必ず求めます。このアプリからはまだ送れないため、承認できません。
      </div>
    );
  }
  return (
    <div className="condition-choice" role="group" aria-label="eBay の商品の状態を選ぶ">
      <p>
        <strong>商品の状態を選んでください。</strong>
        今の「{ebayConditionLabel(current)}」は、eBay のこのカテゴリでは使えません。実物にいちばん近いものを選んでください。
      </p>
      <div className="condition-choice-options">
        {check.allowed.map((c) => (
          <button key={c} type="button" className="secondary" disabled={saving !== null} onClick={() => void choose(c)}>
            {saving === c ? "保存中..." : ebayConditionLabel(c)}
          </button>
        ))}
      </div>
      {error && <div className="auth-error" role="alert">{error}</div>}
    </div>
  );
}
