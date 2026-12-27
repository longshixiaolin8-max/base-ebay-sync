import { EmptyState } from "@/components/Skeleton";
import type { TurnoverHeatmapData } from "./types";

/** How many were sold each week, by category: the darker, the more. */
export function WeeklyUnits({ data }: { data: TurnoverHeatmapData }) {
  if (data.categories.length === 0) {
    return <EmptyState>この期間はまだ売れた商品がありません。</EmptyState>;
  }
  const most = Math.max(1, ...data.cells.flat());
  // Never darker than about half, so the number on it stays readable.
  const shade = (n: number) => (n === 0 ? "var(--neutral-soft)" : `color-mix(in srgb, var(--accent) ${Math.round((n / most) * 38 + 8)}%, var(--surface))`);
  return (
    <div className="table-wrapper">
      <table className="heatmap-table">
        <thead>
          <tr>
            <th>週のはじめ</th>
            {data.categories.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.weeks.map((week, wi) => (
            <tr key={week}>
              <td className="heatmap-week-label">{week.split("-").map(Number).join("/")}〜</td>
              {data.categories.map((c, ci) => {
                const n = data.cells[ci]?.[wi] ?? 0;
                return (
                  <td key={c} className="heatmap-cell" style={{ background: shade(n) }}>
                    {n}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
