"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { todayTasks, type TodaySummary } from "./today-tasks";

const CHANNEL_LABEL: Record<string, string> = { ebay: "eBay", base: "BASE", shopify: "Shopify" };

/**
 * V18 今日やること: orders to ship, tracking to send, listings and prices waiting on the
 * merchant, and errors -- in one place, most urgent first, each linking to where it is done.
 */
export function TodayPanel() {
  const [s, setS] = useState<TodaySummary | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    apiGet<TodaySummary>("/admin/today")
      .then(setS)
      .catch(() => setFailed(true));
  }, []);
  if (failed) return null;
  if (!s) return <div className="card card-pad" style={{ marginBottom: "1rem" }}>今日やることを確認中...</div>;

  const tasks = todayTasks(s);
  return (
    <section className="card card-pad" style={{ marginBottom: "1rem" }} aria-label="今日やること">
      <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.5rem" }}>今日やること</h2>
      {tasks.length === 0 ? (
        <p style={{ margin: 0 }}>対応が必要なものはありません。</p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
          {tasks.map((t) => (
            <li key={t.key} style={{ margin: "0.25rem 0" }}>
              <Link href={t.href}>{t.label}</Link>
              {t.urgent && <strong style={{ color: "var(--danger, #c62828)" }}> 至急</strong>}
              {t.hint && <span style={{ color: "var(--fg-subtle)", fontSize: "0.8rem" }}> — {t.hint}</span>}
            </li>
          ))}
        </ul>
      )}
      {s.unshipped.oldest.length > 0 && (
        <details style={{ marginTop: "0.6rem" }}>
          <summary>未発送の注文（古い順）</summary>
          <ul style={{ margin: "0.4rem 0 0", paddingLeft: "1.1rem", fontSize: "0.85rem" }}>
            {s.unshipped.oldest.map((o) => (
              <li key={o.orderId}>
                {new Date(o.placedAt).toLocaleDateString("ja-JP")} {CHANNEL_LABEL[o.channel] ?? o.channel} {o.title}
                {o.shipToCountryCode ? `（${o.shipToCountryCode}）` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
