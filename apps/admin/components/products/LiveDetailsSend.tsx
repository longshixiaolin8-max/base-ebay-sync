"use client";

import { useState } from "react";
import { EBAY_ITEM_CONDITIONS, ebayConditionLabel } from "@/lib/ai-draft-copy";
import { apiErrorText, apiPost, ApiError } from "@/lib/api-client";
import { detailChanges, refusalParts } from "./live-details";

interface Saved {
  itemSpecifics: Record<string, string | null>;
  condition: string;
  descriptionHtmlEn?: string;
  stillInText: string[];
}

/** Under the item details of a listing on eBay: its condition, and sending both there after a second press. */
export function LiveDetailsSend({
  productId,
  itemSpecifics,
  edits,
  condition,
  onSaved,
  onMissing,
}: {
  productId: string;
  itemSpecifics: Record<string, string | null>;
  edits: Record<string, string>;
  condition: string;
  onSaved: (saved: Saved) => void;
  /** eBay requires these and they are empty: the page shows a field for each. */
  onMissing: (names: string[]) => void;
}) {
  const [chosen, setChosen] = useState(condition);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "confirming" | "sending">("idle");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Saved | null>(null);
  const changes = detailChanges(itemSpecifics, edits, condition, chosen);

  async function send() {
    setState("sending");
    setError(null);
    try {
      const saved = await apiPost<Saved>(`/admin/products/${productId}/live-details`, { itemSpecifics: edits, condition: chosen });
      setSent(saved);
      onSaved(saved);
    } catch (err) {
      setError(apiErrorText(err));
      const parts = refusalParts(err instanceof ApiError ? err.message : "");
      if (parts.missing.length > 0) onMissing(parts.missing);
      if (parts.allowed.length > 0) setAllowed(parts.allowed);
    } finally {
      setState("idle");
    }
  }

  if (state !== "idle") {
    return (
      <div className="live-details">
        <p className="review-confirm">出品中の内容を、次のように変えます。よろしいですか？</p>
        <dl className="kv-list">
          {changes.map((c) => (
            <div key={c.label}>
              <dt>{c.label}</dt>
              <dd>
                {c.before} → {c.after}
              </dd>
            </div>
          ))}
        </dl>
        <div className="page-actions">
          <button type="button" className="secondary" onClick={() => setState("idle")} disabled={state === "sending"}>
            やめる
          </button>
          <button type="button" onClick={() => void send()} disabled={state === "sending"}>
            {state === "sending" ? "送っています..." : "変える"}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="live-details">
      <label className="specifics-field">
        <span>商品の状態</span>
        <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
          {[...new Set([chosen, condition, ...(allowed.length > 0 ? allowed : EBAY_ITEM_CONDITIONS)])].map((c) => (
            <option key={c} value={c}>
              {ebayConditionLabel(c)}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {changes.length > 0 ? (
        <button type="button" style={{ width: "100%" }} onClick={() => setState("confirming")}>
          直した内容を eBay に送る
        </button>
      ) : sent ? (
        <>
          <p style={{ color: "var(--success)" }}>✓ 変更を受け付けました。eBay に出るまで数分かかります。</p>
          {sent.stillInText.length > 0 && (
            <p className="auth-error" role="status">
              英語のタイトルか説明に、前の内容（{sent.stillInText.join("、")}）が残っています。上の「商品を編集」で直してください。
            </p>
          )}
        </>
      ) : (
        <p className="inventory-detail-hint">この商品は eBay に出ています。直すと、eBay に送るボタンが出ます。</p>
      )}
    </div>
  );
}
