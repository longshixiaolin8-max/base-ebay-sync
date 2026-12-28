"use client";

import { useEffect, useState } from "react";
import { apiErrorText, ApiError, apiGet } from "@/lib/api-client";
import { lastErrorCell, runHealth, SCHEDULED_ROUTES, type RunHealth, type ScheduledRunRecord } from "@/lib/cron-schedule";
import { relativeTime } from "@/lib/format";

const HEALTH_LABEL: Record<RunHealth, string> = {
  ok: "正常",
  failing: "失敗中",
  late: "停止の疑い",
  never: "記録なし",
};
const HEALTH_COLOR: Record<RunHealth, string> = {
  ok: "var(--success, #15803d)",
  failing: "var(--danger, #b91c1c)",
  late: "var(--danger, #b91c1c)",
  never: "var(--warning, #b45309)",
};

/**
 * Operator only: whether the Worker's per-minute Cron Trigger really runs each scheduled
 * route (sync, listing, repricing...). Read from scheduled_runs -- no Cloudflare dashboard
 * needed. 「記録なし」 right after a deploy is normal until the route's first run.
 */
export function ScheduledRunsPanel() {
  const [runs, setRuns] = useState<ScheduledRunRecord[] | null>(null);
  const [now, setNow] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGet<{ now: string; runs: ScheduledRunRecord[] }>("/admin/ops/scheduled-runs")
      .then((res) => {
        setRuns(res.runs);
        setNow(Date.parse(res.now));
      })
      .catch((err: unknown) => {
        if (!(err instanceof ApiError && err.status === 403)) setError(apiErrorText(err));
      });
  }, []);

  if (error) return <p style={{ color: "var(--danger, #b91c1c)" }}>定期実行の状態を取得できませんでした: {error}</p>;
  if (!runs) return null;
  const byRoute = new Map(runs.map((r) => [r.route, r]));
  const rows = SCHEDULED_ROUTES.map((route) => ({ route, record: byRoute.get(route.path), health: runHealth(route, byRoute.get(route.path), now) }));
  const problems = rows.filter((r) => r.health !== "ok").length;

  return (
    <div className="table-wrapper" style={{ marginBottom: "1.5rem", padding: "1rem" }}>
      <h2 style={{ marginTop: 0 }}>定期実行の状態</h2>
      <p style={{ fontSize: "0.85rem" }}>
        {problems === 0 ? "すべての定期実行が予定どおり動いています。" : `${problems}件の定期実行に確認が必要です。`}
      </p>
      <table>
        <thead>
          <tr>
            <th>処理</th>
            <th>状態</th>
            <th>最後の成功</th>
            <th>所要時間</th>
            <th>最後のエラー</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ route, record, health }) => (
            <tr key={route.path}>
              <td>
                <code>{route.path.replace(/^\/api\//, "")}</code>
              </td>
              <td style={{ color: HEALTH_COLOR[health], fontWeight: 600, whiteSpace: "nowrap" }}>
                {HEALTH_LABEL[health]}
                {health === "failing" && record ? `(${record.consecutiveFailures}回連続)` : ""}
              </td>
              <td>{record?.lastOkAt ? relativeTime(record.lastOkAt) : "—"}</td>
              <td>{record?.lastDurationMs != null ? `${record.lastDurationMs.toLocaleString("ja-JP")}ms` : "—"}</td>
              <td style={{ fontSize: "0.8rem", maxWidth: "24rem", overflowWrap: "anywhere" }}>
                <LastErrorCell record={record} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LastErrorCell({ record }: { record: ScheduledRunRecord | undefined }) {
  const cell = lastErrorCell(record);
  if (!cell) return <>—</>;
  const when = record?.lastErrorAt ? relativeTime(record.lastErrorAt) : "";
  if (cell.recovered) {
    // Run fine since: a past error, kept for reference, not a current problem.
    return (
      <span style={{ color: "var(--fg-muted)" }} title={cell.text}>
        なし({when}に一時エラー、その後は正常)
      </span>
    );
  }
  return (
    <>
      {when} {cell.text}
    </>
  );
}
