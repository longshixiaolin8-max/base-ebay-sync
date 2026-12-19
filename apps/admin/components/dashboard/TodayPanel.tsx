"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { OPTIONAL_SETUP_STEPS, setupSteps, todayTasks, type TodaySummary } from "./today-tasks";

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
  const steps = s.setup ? setupSteps(s.setup) : [];
  const required = steps.filter((x) => !OPTIONAL_SETUP_STEPS.has(x.key));
  const setupOpen = required.some((x) => !x.done);
  const next = steps.find((x) => !x.done);
  return (
    <>
    {setupOpen && (
      <section className="card card-pad" style={{ marginBottom: "1rem" }} aria-label="はじめに">
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.3rem" }}>
          はじめに（{required.filter((x) => x.done).length}/{required.length} 完了）
        </h2>
        <p className="inventory-detail-hint" style={{ margin: "0 0 0.5rem" }}>
          すべて終わると、BASEに商品を登録するだけでeBayへの出品・在庫・価格が自動で連動します。
        </p>
        <ol style={{ margin: 0, paddingLeft: "1.3rem" }}>
          {steps.map((x) => (
            <li key={x.key} style={{ margin: "0.2rem 0", color: x.done ? "var(--fg-subtle)" : undefined }}>
              {x.done ? (
                <span>✓ {x.label}</span>
              ) : (
                <Link href={x.href} style={{ fontWeight: x === next ? 700 : undefined }}>
                  {x.label}
                  {x === next ? " ← 次はここ" : ""}
                </Link>
              )}
            </li>
          ))}
        </ol>
      </section>
    )}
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
    </>
  );
}
