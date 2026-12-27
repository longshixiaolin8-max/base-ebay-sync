import type { CSSProperties } from "react";
import type { ChannelBreakdown } from "./types";

const CATEGORIES: Array<{ key: keyof ChannelBreakdown; label: string }> = [
  { key: "revenueJpy", label: "売上" },
  { key: "costJpy", label: "仕入れ値" },
  { key: "feesJpy", label: "手数料" },
  { key: "shippingJpy", label: "送料" },
  { key: "profitJpy", label: "利益" },
];

/**
 * New grouped bar chart (5 categories x 2 channels) -- no grouped-bar component existed
 * anywhere in this repo. 利益 also reflects ad spend/FX cost/return amount (not shown as
 * their own bars here), so 売上-原価-手数料-送料 will not always exactly equal 利益 for a
 * channel that has any of those -- same caveat the API response documents.
 */
export function ChannelProfitChart({ base, ebay, formatJpy }: { base: ChannelBreakdown; ebay: ChannelBreakdown; formatJpy: (jpy: number) => string }) {
  const maxValue = Math.max(1, ...CATEGORIES.flatMap((c) => [Math.abs(base[c.key]), Math.abs(ebay[c.key])]));

  const loss = CATEGORIES.some((c) => base[c.key] < 0 || ebay[c.key] < 0);
  const bar = (value: number, color: string) => {
    const style: CSSProperties & { "--size": string } = { "--size": `${(Math.abs(value) / maxValue) * 100}%` };
    if (value < 0) style.border = `2px dashed ${color}`;
    else style.background = color;
    return (
      <div className="channel-profit-bar-wrap">
        <div className="channel-profit-bar-value">{formatJpy(value)}</div>
        <div
          className="channel-profit-bar"
          style={style}
        />
      </div>
    );
  };

  return (
    <div className="channel-profit-chart">
      <div className="chart-legend">
        <span className="chart-legend-item">
          <span className="chart-legend-dot" style={{ background: "#2a78d6" }} /> BASE
        </span>
        <span className="chart-legend-item">
          <span className="chart-legend-dot" style={{ background: "#3aa876" }} /> eBay
        </span>
      </div>
      <div className="channel-profit-groups">
        {CATEGORIES.map((c) => (
          <div key={c.key} className="channel-profit-group">
            <div className="channel-profit-bars">
              {bar(base[c.key], "#2a78d6")}
              {bar(ebay[c.key], "#3aa876")}
            </div>
            <div className="channel-profit-group-label">{c.label}</div>
          </div>
        ))}
      </div>
      <p className="channel-profit-note">{loss && "点線の棒は赤字(マイナス)です。"}
        利益からは広告費・為替の費用・返金も引くので、売上からほかの3つを引いた数と合わないことがあります。</p>
    </div>
  );
}
