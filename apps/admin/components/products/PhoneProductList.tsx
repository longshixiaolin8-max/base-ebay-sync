import { Badge } from "@/components/ui/Badge";
import { ChevronIcon } from "@/components/icons";
import { baseBadge, ebayBadge } from "@/lib/product-list";

export interface PhoneProduct {
  id: string;
  title: string;
  images: string[];
  priceJpy: number;
  baseListingState: string | null;
  ebayListingStatus: string | null;
  ebayListingError: string | null;
  inventory: { available: number } | null;
}

/** The products on a phone: tap one to see it, or, while choosing several, to choose it. */
export function PhoneProductList({
  products,
  chosen,
  onOpen,
  onChoose,
}: {
  products: PhoneProduct[];
  /** Given while choosing several. */
  chosen: ReadonlyMap<string, unknown> | null;
  onOpen: (id: string) => void;
  onChoose: (id: string, on: boolean) => void;
}) {
  return (
    <ul className="review-list">
      {products.map((p) => {
        const base = baseBadge(p.baseListingState);
        const ebay = ebayBadge(p);
        const on = chosen?.has(p.id) ?? false;
        return (
          <li key={p.id}>
            <button
              type="button"
              className="review-list-item"
              onClick={() => (chosen ? onChoose(p.id, !on) : onOpen(p.id))}
              {...(chosen ? { role: "checkbox", "aria-checked": on } : {})}
            >
              {chosen && (
                <span className="product-choose-mark" data-on={on} aria-hidden="true">
                  {on ? "✓" : ""}
                </span>
              )}
              {p.images[0] ? <img src={p.images[0]} alt="" className="review-list-thumb" /> : <span className="review-list-thumb" aria-hidden="true" />}
              <span className="review-list-body">
                <span className="review-list-title">{p.title}</span>
                <span className="order-list-line">
                  <Badge tone={base.tone}>BASE: {base.label}</Badge>
                  <Badge tone={ebay.tone}>eBay: {ebay.label}</Badge>
                </span>
                {ebay.why && <span className="products-why">{ebay.why}</span>}
                <span className="order-list-line">
                  <span>¥{p.priceJpy.toLocaleString()}</span>
                  {p.inventory && (p.inventory.available > 0 ? <span>在庫 {p.inventory.available}点</span> : <strong>在庫なし</strong>)}
                </span>
              </span>
              {!chosen && <ChevronIcon className="review-list-chevron" aria-hidden="true" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
