import { ebayConditionLabel } from "@/lib/ai-draft-copy";
import { sanitizeDraftHtml } from "@/lib/sanitize-html";
import { EbayPageLink } from "@/components/products/EbayPageLink";
import type { AiListingDraftRow, ChannelListingRow, ProductDetailRow } from "./types";

function formatJpy(value: number): string {
  return `¥${value.toLocaleString()}`;
}

function formatUsdCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

interface DraftComparisonPanelProps {
  product: ProductDetailRow;
  draft: AiListingDraftRow;
  ebayListing?: ChannelListingRow;
  /** The price eBay will get (fees, shipping and profit included), when the price settings give one. */
  ebayPriceUsdCents?: number | null;
  /** That price was just typed and is not saved yet. */
  priceTyped?: boolean;
}

/** The image's side-by-side "BASE の商品" / "eBay に出す内容" panel -- every
 *  field here is real (ProductMaster's own Japanese content vs. the AI draft's English
 *  content), no fabricated fields. "商品ページを開く" (a link to the BASE listing itself)
 *  is intentionally omitted: product_master has no stored BASE item URL to link to. */
export function DraftComparisonPanel({ product, draft, ebayListing, ebayPriceUsdCents, priceTyped = false }: DraftComparisonPanelProps) {
  return (
    <div className="draft-compare-grid">
      <div className="draft-compare-col">
        <div className="draft-compare-col-title">BASE の商品</div>
        {product.images[0] && <img src={product.images[0]} alt="" className="draft-compare-thumb" />}
        <dl className="kv-list">
          <div>
            <dt>商品名</dt>
            <dd>{product.title}</dd>
          </div>
          <div>
            <dt>商品番号</dt>
            <dd>{product.sku}</dd>
          </div>
          <div>
            <dt>価格</dt>
            <dd>{formatJpy(product.priceJpy)}</dd>
          </div>
          <div>
            <dt>商品説明</dt>
            <dd>{product.descriptionJa || "—"}</dd>
          </div>
        </dl>
      </div>
      <div className="draft-compare-col">
        <div className="draft-compare-col-title">eBay に出す内容</div>
        {product.images[0] && <img src={product.images[0]} alt="" className="draft-compare-thumb" />}
        <dl className="kv-list">
          <div>
            <dt>商品名</dt>
            <dd>{draft.titleEn}</dd>
          </div>
          <div>
            <dt>価格</dt>
            <dd>
              {ebayPriceUsdCents != null ? (
                <>
                  {formatUsdCents(ebayPriceUsdCents)}
                  <span className="draft-compare-note">
                    {priceTyped ? "入力した価格（まだ保存していません）" : draft.priceSetBy === "merchant" ? "保存した価格" : "eBay の手数料・送料・利益を入れて計算した価格"}
                  </span>
                </>
              ) : draft.suggestedPriceUsd != null ? (
                <>
                  {formatUsdCents(draft.suggestedPriceUsd)}
                  <span className="draft-compare-note">円をドルに直しただけの目安です。手数料・送料は入っていません。</span>
                </>
              ) : (
                "未設定"
              )}
            </dd>
          </div>
          <div>
            <dt>商品の状態</dt>
            <dd>{ebayConditionLabel(draft.condition)}</dd>
          </div>
          <div>
            <dt>商品説明</dt>
            <dd dangerouslySetInnerHTML={{ __html: sanitizeDraftHtml(draft.descriptionHtmlEn) }} />
          </div>
        </dl>
        {/* externalId is our SKU, not eBay's item number: the page URL has to come from eBay. */}
        {ebayListing?.externalId && <EbayPageLink productId={product.id} />}
      </div>
    </div>
  );
}
