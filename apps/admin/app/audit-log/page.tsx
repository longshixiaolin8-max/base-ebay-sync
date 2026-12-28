"use client";

import type { AuditLogEntry } from "@ai-ec/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { auditActorText, auditEntryText } from "@/lib/audit-action-copy";
import { auditDetails, type AuditDetail } from "@/lib/audit-details";
import { japanDate } from "@/lib/japan-date";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { DownloadIcon } from "@/components/icons";

interface Row {
  id: string;
  what: string;
  who: string;
  product: string | null;
  details: AuditDetail[];
  day: string;
  time: string;
  /** YYYY-MM in Japan. */
  month: string;
}

const TOKYO = { timeZone: "Asia/Tokyo" } as const;

function toRow(e: AuditLogEntry): Row {
  const at = new Date(e.createdAt);
  return {
    id: e.id,
    what: auditEntryText(e),
    who: auditActorText(e.actor),
    product: e.productTitle ?? null,
    details: auditDetails(e),
    day: at.toLocaleDateString("ja-JP", { ...TOKYO, year: "numeric", month: "long", day: "numeric", weekday: "short" }),
    time: at.toLocaleTimeString("ja-JP", { ...TOKYO, hour: "2-digit", minute: "2-digit" }),
    month: at.toLocaleDateString("sv-SE", TOKYO).slice(0, 7),
  };
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

const uniqueSorted = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, "ja"));

export default function AuditLogPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [period, setPeriod] = useState<"all" | "this_month" | "last_month">("all");
  const [who, setWho] = useState("all");
  const [what, setWhat] = useState("all");

  const load = useCallback(() => {
    setLoading(true);
    setFailed(false);
    apiGet<{ auditLog: AuditLogEntry[] }>("/admin/audit-log")
      .then((res) => setRows(res.auditLog.map(toRow)))
      .catch((err) => {
        setFailed(true);
        notify(`操作の記録を読み込めませんでした: ${apiErrorText(err)}`);
      })
      .finally(() => setLoading(false));
  }, [notify]);

  useEffect(() => {
    if (ready) load();
  }, [ready, load]);

  const people = useMemo(() => uniqueSorted(rows.map((r) => r.who)), [rows]);
  const kinds = useMemo(() => uniqueSorted(rows.map((r) => r.what)), [rows]);

  const filtered = useMemo(() => {
    const thisMonth = japanDate().slice(0, 7);
    const [y, m] = thisMonth.split("-").map(Number) as [number, number];
    const lastMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    return rows.filter(
      (r) =>
        (who === "all" || r.who === who) &&
        (what === "all" || r.what === what) &&
        (period === "all" || r.month === (period === "this_month" ? thisMonth : lastMonth)),
    );
  }, [rows, who, what, period]);

  const days = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const r of filtered) map.set(r.day, [...(map.get(r.day) ?? []), r]);
    return [...map.entries()];
  }, [filtered]);

  function exportCsv() {
    const lines = filtered.map((r) =>
      [`${r.day} ${r.time}`, r.who, r.what, r.product ?? "", r.details.map((d) => `${d.label}: ${d.text}`).join(" / ")].map(csvEscape).join(","),
    );
    const csv = ["日時,だれが,したこと,商品,くわしく", ...lines].join("\n");
    const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-log-${japanDate()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <Topbar />
      <div className="page">
        <div className="page-header">
          <div>
            <h1>操作の記録</h1>
            <p className="page-lead">いつ、だれが、何をしたかを、新しい順に200件まで見られます。「自動」はこのサービスがした作業です。</p>
          </div>
          <button type="button" className="secondary" onClick={exportCsv} disabled={filtered.length === 0}>
            <DownloadIcon /> 表計算用に保存(CSV)
          </button>
        </div>

        <div className="audit-filters">
          <select aria-label="期間" value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
            <option value="all">すべての期間</option>
            <option value="this_month">今月</option>
            <option value="last_month">先月</option>
          </select>
          <select aria-label="だれが" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="all">すべての人と自動</option>
            {people.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <select aria-label="したこと" value={what} onChange={(e) => setWhat(e.target.value)}>
            <option value="all">すべての操作</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </div>

        {!ready || loading ? (
          <SkeletonRows />
        ) : failed ? (
          <div className="table-wrapper">
            <LoadFailed onRetry={load} />
          </div>
        ) : filtered.length === 0 ? (
          <div className="table-wrapper">
            <EmptyState>{rows.length === 0 ? "まだ記録がありません。" : "この条件に合う記録はありません。"}</EmptyState>
          </div>
        ) : (
          <div className="audit-timeline">
            {days.map(([day, dayRows]) => (
              <div key={day} className="audit-day-group">
                <div className="audit-day-header">{day}</div>
                {dayRows.map((r) => (
                  <EntryRow key={r.id} row={r} expanded={expandedId === r.id} onToggle={() => setExpandedId(expandedId === r.id ? null : r.id)} />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function EntryRow({ row, expanded, onToggle }: { row: Row; expanded: boolean; onToggle: () => void }) {
  const opens = row.details.length > 0;
  const body = (
    <>
      <span className="audit-entry-what">
        <span className="audit-entry-title">{row.what}</span>
        {row.product && <span className="audit-entry-sub">{row.product}</span>}
        <span className="audit-entry-sub">{row.who}</span>
      </span>
      <span className="audit-entry-time">{row.time}</span>
      <span className="audit-entry-mark" aria-hidden="true">
        {opens ? (expanded ? "▲" : "▼") : ""}
      </span>
    </>
  );
  return (
    <div className="audit-entry">
      {opens ? (
        <button type="button" className="audit-entry-main" onClick={onToggle} aria-expanded={expanded}>
          {body}
        </button>
      ) : (
        <div className="audit-entry-main">{body}</div>
      )}
      {expanded && opens && (
        <div className="audit-entry-detail">
          <dl className="kv-list">
            {row.details.map((d) => (
              <div key={d.label}>
                <dt>{d.label}</dt>
                <dd>{d.text}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
