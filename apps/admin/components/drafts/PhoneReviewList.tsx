import { ChevronIcon } from "@/components/icons";
import type { OpenReview, ReviewRow } from "./review-list";

/** The phone's review screen before a product is opened: one short row per product. */
export function PhoneReviewList({ rows, onOpen }: { rows: ReviewRow[]; onOpen: (open: OpenReview) => void }) {
  return (
    <ul className="review-list">
      {rows.map((r) => (
        <li key={`${r.kind}:${r.productId}`}>
          <button type="button" className="review-list-item" onClick={() => onOpen({ kind: r.kind, productId: r.productId })}>
            {r.image ? <img src={r.image} alt="" className="review-list-thumb" /> : <span className="review-list-thumb" aria-hidden="true" />}
            <span className="review-list-body">
              <span className="review-list-title">{r.title}</span>
              <span className={`badge ${r.tone}`}>{r.todo}</span>
            </span>
            <ChevronIcon className="review-list-chevron" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
