import type { Funnel } from "./types";

/** How many products got a listing text in the period, how many of those are on eBay, and how many of those sold. */
export function ListingSteps({ funnel }: { funnel: Funnel }) {
  const share = (n: number) => (funnel.generated > 0 ? Math.round((n / funnel.generated) * 100) : 0);
  const steps = [
    { label: "出品文ができた商品", value: funnel.generated },
    { label: "そのうち eBay に出ている商品", value: funnel.published },
    { label: "そのうち注文があった商品", value: funnel.ordered },
  ];
  return (
    <ul className="bar-lines">
      {steps.map((s, i) => (
        <li key={s.label} data-tone="total">
          <span className="bar-lines-head">
            <span>{s.label}</span>
            <strong>
              {s.value.toLocaleString()}個{i > 0 && funnel.generated > 0 && ` (${share(s.value)}%)`}
            </strong>
          </span>
          <span className="bar-lines-track" aria-hidden="true">
            <span style={{ width: `${share(s.value)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}
