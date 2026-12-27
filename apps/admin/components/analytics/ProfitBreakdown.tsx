import { profitRows, type ProfitParts } from "@/lib/analytics-view";

/** From the sales down to the profit, one line each. */
export function ProfitBreakdown({ data, missing }: { data: ProfitParts; missing: { cost: number; fees: number } }) {
  return (
    <ul className="bar-lines">
      {profitRows(data, missing).map((r) => (
        <li key={r.label} data-tone={r.tone}>
          <span className="bar-lines-head">
            <span>{r.label}</span>
            <strong>{r.text}</strong>
          </span>
          <span className="bar-lines-track" aria-hidden="true">
            <span style={{ width: `${r.width}%` }} />
          </span>
          {r.note && <span className="bar-lines-note">{r.note}</span>}
        </li>
      ))}
    </ul>
  );
}
