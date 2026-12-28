import { Badge } from "@/components/ui/Badge";
import { ChevronIcon } from "@/components/icons";
import { DIFF_STATUS_LABEL, DIFF_STATUS_TONE, diffLabel } from "@/lib/inventory-copy";
import type { InventoryProductRow } from "./types";

/** The stock watch on a phone: tap a product to see it, or, while choosing several, to choose it. */
export function PhoneStockList({
  products,
  chosen,
  onOpen,
  onChoose,
}: {
  products: InventoryProductRow[];
  /** Given while choosing several. */
  chosen: ReadonlySet<string> | null;
  onOpen: (id: string) => void;
  onChoose: (id: string) => void;
}) {
  return (
    <ul className="review-list">
      {products.map((p) => {
        const on = chosen?.has(p.id) ?? false;
        const { code, diff } = p.diffStatus;
        return (
          <li key={p.id}>
            <button type="button" className="review-list-item" onClick={() => (chosen ? onChoose(p.id) : onOpen(p.id))} {...(chosen ? { role: "checkbox", "aria-checked": on } : {})}>
              {chosen && (
                <span className="product-choose-mark" data-on={on} aria-hidden="true">
                  {on ? "✓" : ""}
                </span>
              )}
              {p.images[0] ? <img src={p.images[0]} alt="" className="review-list-thumb" /> : <span className="review-list-thumb" aria-hidden="true" />}
              <span className="review-list-body">
                <span className="review-list-title">{p.title}</span>
                <span className="order-list-line">
                  <Badge tone={DIFF_STATUS_TONE[code] ?? "neutral"}>{DIFF_STATUS_LABEL[code] ?? code}</Badge>
                  {code === "attention" && diff ? <span>{diffLabel(code, diff)}</span> : null}
                </span>
                <span className="order-list-line">
                  <span>在庫 {p.inventory?.onHand ?? "—"}</span>
                  <span>
                    出す数 BASE {p.inventory?.sellableByChannel.base ?? "—"} / eBay {p.inventory?.sellableByChannel.ebay ?? "—"}
                  </span>
                  {p.safetyStockBuffer > 0 && <span>取り置き {p.safetyStockBuffer}</span>}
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
