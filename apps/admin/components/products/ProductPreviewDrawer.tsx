"use client";

import { RefusalText } from "@/components/products/DraftChecks";
import { ebayRefusalJa } from "@/lib/ebay-refusal-copy";
import Link from "next/link";
import { useEffect, useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { ebayConditionLabel } from "@/lib/ai-draft-copy";
import { ebayUpdateRefused, productOriginLabel } from "@/lib/channel-status";
import { baseBadge, baseStateOf, ebayBadge, PRODUCT_STATUS_LABEL } from "@/lib/product-list";
import { useToast } from "@/components/Toast";
import { LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Drawer } from "@/components/ui/Drawer";
import { Tabs } from "@/components/ui/Tabs";
import { Badge } from "@/components/ui/Badge";

interface ProductMasterRow {
  id: string;
  sku: string;
  title: string;
  descriptionJa: string;
  brand: string | null;
  material: string | null;
  sizeLabel: string | null;
  priceJpy: number;
  images: string[];
  status: string;
  costJpy: number | null;
  sourceChannel: string;
}

interface ChannelListingRow {
  channel: string;
  status: string;
  externalId: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

interface AiListingDraftRow {
  id: string;
  titleEn: string;
  needsHumanReview: boolean;
  condition: string;
}

interface InventoryBreakdown {
  onHand: number;
  reserved: number;
  available: number;
  safetyBuffer: number;
  sellableByChannel: Record<string, number>;
}

function formatJpy(value: number | null): string {
  return value == null ? "—" : `¥${value.toLocaleString()}`;
}

/**
 * A read-only quick-look drawer for one row of the products table -- built entirely from
 * GET /admin/products/{id} + GET /admin/products/{id}/inventory-breakdown, the same two
 * calls /products/detail already uses. Deliberately does NOT reimplement that page's ~700
 * lines of editing logic (purchase cost, pricing overrides, inventory reconstruction, sync
 * trace, AI draft correction) -- every section here links out to the real editor instead, so
 * there is exactly one place that logic lives.
 */
export function ProductPreviewDrawer({ productId, onClose }: { productId: string | null; onClose: () => void }) {
  const { notify } = useToast();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [product, setProduct] = useState<ProductMasterRow | null>(null);
  const [listings, setListings] = useState<ChannelListingRow[]>([]);
  const [draft, setDraft] = useState<AiListingDraftRow | null>(null);
  const [inventory, setInventory] = useState<InventoryBreakdown | null>(null);
  const [hold, setHold] = useState<{ reasons: string[] } | null>(null);
  const [tab, setTab] = useState("basic");

  useEffect(() => {
    if (!productId) return;
    // Closed, or another row opened: this answer is not wanted any more.
    let left = false;
    setLoading(true);
    setFailed(false);
    setProduct(null);
    setTab("basic");
    Promise.all([
      apiGet<{ product: ProductMasterRow; listings: ChannelListingRow[]; draft: AiListingDraftRow | null; hold?: { reasons: string[] } | null }>(
        `/admin/products/${productId}`,
      ),
      apiGet<InventoryBreakdown | null>(`/admin/products/${productId}/inventory-breakdown`).catch(() => null),
    ])
      .then(([detail, inv]) => {
        if (left) return;
        setProduct(detail.product);
        setListings(detail.listings);
        setDraft(detail.draft);
        setHold(detail.hold ?? null);
        setInventory(inv);
      })
      .catch((err) => {
        if (left) return;
        setFailed(true);
        notify(`商品情報を読み込めませんでした: ${apiErrorText(err)}`);
      })
      .finally(() => {
        if (!left) setLoading(false);
      });
    return () => {
      left = true;
    };
  }, [productId, attempt, notify]);

  const ebayListing = listings.find((l) => l.channel === "ebay");
  const ebay = ebayBadge({ ebayListingStatus: ebayListing?.status ?? null, ebayListingError: ebayListing?.lastError ?? null });
  const baseListing = listings.find((l) => l.channel === "base");
  const base = baseBadge(baseStateOf(baseListing));
  const editHref = productId ? `/products/detail?id=${productId}` : "#";

  return (
    <Drawer open={productId !== null} onClose={onClose} title={product?.title ?? "商品プレビュー"}>
      {failed ? (
        <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />
      ) : loading || !product ? (
        <SkeletonRows count={4} />
      ) : (
        <>
          <div className="drawer-product-gallery">
            {product.images[0] ? (
              <img src={product.images[0]} alt="" className="drawer-product-hero" />
            ) : (
              <div className="drawer-product-hero drawer-product-hero-empty" aria-hidden="true" />
            )}
            {product.images.length > 1 && (
              <div className="drawer-product-thumbs">
                {product.images.slice(1, 4).map((src) => (
                  <img key={src} src={src} alt="" />
                ))}
                {product.images.length > 4 && <div className="drawer-product-thumb-more">+{product.images.length - 4}</div>}
              </div>
            )}
          </div>

          <div className="drawer-product-badges">
            <Badge tone={product.status === "active" ? "ok" : product.status === "sold_out" ? "error" : "neutral"}>
              {product.status === "draft" && product.sku.startsWith("app-")
                ? "英語の下書き前"
                : (PRODUCT_STATUS_LABEL[product.status] ?? product.status)}
            </Badge>
            <Badge tone={base.tone}>BASE: {base.label}</Badge>
            {ebayListing && (
              <Badge tone={ebay.tone} title={ebay.why}>
                eBay: {ebay.label}
              </Badge>
            )}
            {!ebayListing && hold && <Badge tone="error">eBay: 確認が必要</Badge>}
          </div>
          {!ebayListing && hold && (
            <p className="new-listing-field-error" role="alert">
              英語の下書きを作れませんでした: {hold.reasons.join(" / ")}。「詳細を編集」で直すと、作り直します。
            </p>
          )}

          <div className="drawer-product-sku">商品番号: {product.sku}</div>

          <Tabs
            tabs={[
              { id: "basic", label: "基本情報" },
              { id: "pricing", label: "価格・在庫" },
              { id: "ai", label: "英語の出品文" },
            ]}
            active={tab}
            onChange={setTab}
          />

          <div className="drawer-tab-panel">
            {tab === "basic" && (
              <dl className="kv-list">
                <div>
                  <dt>商品名</dt>
                  <dd>{product.title}</dd>
                </div>
                <div>
                  <dt>ブランド</dt>
                  <dd>{product.brand ?? "—"}</dd>
                </div>
                <div>
                  <dt>素材</dt>
                  <dd>{product.material ?? "—"}</dd>
                </div>
                <div>
                  <dt>サイズ</dt>
                  <dd>{product.sizeLabel ?? "—"}</dd>
                </div>
                <div>
                  <dt>最初に登録したサイト</dt>
                  <dd>{productOriginLabel(product)}</dd>
                </div>
                <div>
                  <dt>商品説明</dt>
                  <dd>{product.descriptionJa || "—"}</dd>
                </div>
              </dl>
            )}

            {tab === "pricing" && (
              <>
                <table className="drawer-mini-table">
                  <thead>
                    <tr>
                      <th>販売価格</th>
                      <th>仕入れ値</th>
                      <th>差額(手数料・送料を引く前)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>{formatJpy(product.priceJpy)}</td>
                      <td>{formatJpy(product.costJpy)}</td>
                      <td>
                        {product.costJpy != null
                          ? `${formatJpy(product.priceJpy - product.costJpy)} (${Math.round(((product.priceJpy - product.costJpy) / product.priceJpy) * 1000) / 10}%)`
                          : "仕入れ値が未入力"}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <table className="drawer-mini-table" style={{ marginTop: "0.75rem" }}>
                  <thead>
                    <tr>
                      <th>在庫</th>
                      <th>売れる数</th>
                      <th>eBay に出さず取り置く数</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>{inventory ? inventory.onHand.toLocaleString() : "—"}</td>
                      <td>{inventory ? inventory.available.toLocaleString() : "—"}</td>
                      <td>{inventory ? inventory.safetyBuffer.toLocaleString() : "—"}</td>
                    </tr>
                  </tbody>
                </table>
              </>
            )}

            {tab === "ai" && (
              <dl className="kv-list">
                <div>
                  <dt>出品文</dt>
                  <dd>{draft ? draft.titleEn : "まだありません"}</dd>
                </div>
                {draft && (
                  <>
                    <div>
                      <dt>商品の状態</dt>
                      <dd>{ebayConditionLabel(draft.condition)}</dd>
                    </div>
                    <div>
                      <dt>とくに確かめてほしい点</dt>
                      <dd>{draft.needsHumanReview ? "あります" : "ありません"}</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>BASE と最後にそろえた日時</dt>
                  <dd>{baseListing?.lastSyncedAt ? new Date(baseListing.lastSyncedAt).toLocaleString("ja-JP") : "—"}</dd>
                </div>
                <div>
                  <dt>eBay と最後にそろえた日時</dt>
                  <dd>{ebayListing?.lastSyncedAt ? new Date(ebayListing.lastSyncedAt).toLocaleString("ja-JP") : "—"}</dd>
                </div>
                {ebayListing?.lastError && (ebayListing.status === "error" || ebayUpdateRefused(ebayListing)) && (
                  <div>
                    <dt>eBay に断られた理由</dt>
                    <dd style={{ color: "var(--color-error, #d33)" }}>
                      <RefusalText text={ebayRefusalJa(ebayListing.lastError)} />
                    </dd>
                  </div>
                )}
              </dl>
            )}
          </div>

          <Link href={editHref} className="button drawer-edit-link">
            詳細を編集
          </Link>
        </>
      )}
    </Drawer>
  );
}
