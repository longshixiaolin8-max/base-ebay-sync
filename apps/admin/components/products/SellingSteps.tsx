import Link from "next/link";
import type { CommerceRow } from "@/lib/commerce-copy";
import { EBAY_LISTING_TIPS, sellingSteps } from "@/lib/selling-steps";

/** For a product that has not sold for a while: what its listing lacks, in the order to do it. */
export function SellingSteps({ row }: { row: CommerceRow }) {
  const steps = sellingSteps(row);
  return (
    <>
      <div className="section-eyebrow">売るためにできること</div>
      {steps.length === 0 ? (
        <p className="inventory-detail-hint" style={{ marginBottom: "1.25rem" }}>
          {row.channelStatus.ebay === "published"
            ? "写真と英語の文に、足りないところは見つかりませんでした。下の価格を見直してみてください。"
            : "写真の枚数は足りています。eBay にも出すと、海外の買い手にも見てもらえます。"}
        </p>
      ) : (
        <>
          <ol className="selling-steps">
            {steps.map((s) => (
              <li key={s.id}>
                <strong>{s.what}</strong>
                <p>{s.why}</p>
                {s.link && <Link href={s.link.href}>{s.link.label}</Link>}
              </li>
            ))}
          </ol>
          <p className="inventory-detail-hint" style={{ marginBottom: "1.25rem" }}>
            <a href={EBAY_LISTING_TIPS} target="_blank" rel="noreferrer">eBay の案内（英語）</a>をもとにしています。
          </p>
        </>
      )}
    </>
  );
}
