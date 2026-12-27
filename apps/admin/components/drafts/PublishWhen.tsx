"use client";

import { useState } from "react";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { japanInputToIso, japanTimeText, scheduleRange, usEastTimeText } from "@/lib/publish-schedule";
import type { ScheduledPublish } from "./types";

/** Now, or at a chosen time. `value` is null for now, otherwise what the field holds (Japan time). */
export function PublishWhen({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
  const [range] = useState(() => scheduleRange(Date.now()));
  const iso = value === null ? null : japanInputToIso(value);
  return (
    <div className="publish-when">
      <select aria-label="eBay に出す日時" value={value === null ? "now" : "later"} onChange={(e) => onChange(e.target.value === "now" ? null : "")}>
        <option value="now">今すぐ出す</option>
        <option value="later">日時を選んで出す</option>
      </select>
      {value !== null && (
        <>
          <label>
            <span>日本時間（14日先まで）</span>
            <input type="datetime-local" value={value} min={range.min} max={range.max} onChange={(e) => onChange(e.target.value)} />
          </label>
          <p className="draft-editor-readonly-note">
            {iso && `アメリカ東部では ${usEastTimeText(iso)} です。`}
            値段は、出すときの為替と設定で計算します（自分で決めた値段はそのまま）。数分遅れることがあります。
          </p>
        </>
      )}
    </div>
  );
}

/** An approval waiting for its time: when, whether it still holds, and the way out of it. */
export function ReservedPublish({ productId, reserved, onCanceled }: { productId: string; reserved: ScheduledPublish; onCanceled: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/admin/products/${productId}/cancel-scheduled-listing`, {});
      onCanceled();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card card-pad" role="status">
      <div className="section-eyebrow">eBay に出す予約</div>
      {reserved.changed ? (
        <p className="auth-error">
          予約したあとに内容が変わったため、{japanTimeText(reserved.at)} の予約では出ません。今の内容でよければ、もう一度承認してください。
        </p>
      ) : (
        <p>
          <strong>{japanTimeText(reserved.at)}</strong>（日本時間）に、自動で eBay に出します。もう一度承認すると、この予約と入れ替わります。
        </p>
      )}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button type="button" className="secondary" onClick={() => void cancel()} disabled={busy}>
        {busy ? "取り消しています..." : "予約を取り消す"}
      </button>
    </section>
  );
}
