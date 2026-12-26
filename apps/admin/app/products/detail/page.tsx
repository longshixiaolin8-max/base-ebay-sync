"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ProductSlotActions } from "@/components/products/ProductSlotActions";
import { canRelistOnEbay, EbayEnded } from "@/components/products/EbayEnded";
import { MakeEnglishDraft } from "@/components/products/MakeEnglishDraft";
import { EbayPageLink } from "@/components/products/EbayPageLink";
import { WatcherOffer } from "@/components/products/WatcherOffer";
import { ProductPhotos } from "@/components/products/ProductPhotos";
import { BaseSaleProfit } from "@/components/products/BaseSaleProfit";
import { ProductEditPanel } from "@/components/products/ProductEditPanel";
import { photoEditPlace, ProductPhotoOrder } from "@/components/products/ProductPhotoOrder";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPost, apiErrorText } from "@/lib/api-client";
import { ebayConditionLabel, type ConditionCheck } from "@/lib/ai-draft-copy";
import { DraftChecks, LastRefusal, OtherProduct, RefusalText } from "@/components/products/DraftChecks";
import { priceToSendCents } from "@/components/drafts/price-to-send";
import { TakeHomeLine, type ProfitPreviewData } from "@/components/drafts/ProfitPreview";
import { EbayConditionChoice } from "@/components/products/EbayConditionChoice";
import { guessedAspects, guessWords } from "@/components/drafts/guessed-aspects";
import { aspectLabel, aspectWord } from "@/lib/aspect-label";
import { sanitizeDraftHtml } from "@/lib/sanitize-html";
import { channelStatusList, lastEbayRefusal } from "@/lib/channel-status";
import { useRequireAuth } from "@/lib/use-require-auth";
import { SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { ChevronIcon } from "@/components/icons";
import { ReplenishmentPlanner } from "@/components/inventory/ReplenishmentPlanner";

interface ProductMasterRow {
  id: string;
  sku: string;
  sourceChannel: string;
  title: string;
  descriptionJa: string;
  brand: string | null;
  material: string | null;
  sizeLabel: string | null;
  priceJpy: number;
  images: string[];
  status: string;
  costJpy: number | null;
  purchasedAt: string | null;
  shippingCostUsdCents: number | null;
  targetMarginBasisPoints: number | null;
}

interface SafetyStockRecommendation {
  recommendedBuffer: number;
  salesPerDay: number;
  confidenceScore: number;
  riskMultiplier: number;
}

interface SyncTraceEntry {
  source: "inventory_event" | "audit_log" | "sync_error";
  occurredAt: string;
  summary: string;
}

interface ReconstructPreview {
  reconstructedQuantity: number;
  currentQuantity: number;
  drifted: boolean;
  eventsReplayed: number;
}

interface OrderSummary {
  id: string;
  channel: string;
  externalOrderId: string;
  status: string;
  quantity: number;
  placedAt: string;
}

interface ChannelListing {
  channel: string;
  status: string;
  externalId: string | null;
  lastSyncedAt: string | null;
  lastError?: string | null;
}

interface AiListingDraft {
  id: string;
  titleEn: string;
  descriptionHtmlEn: string;
  categoryCandidates: Array<{ ebayCategoryId: string; label: string }>;
  itemSpecifics: Record<string, string | null>;
  condition: string;
  confidenceFlags: Record<string, "confirmed" | "uncertain" | "unknown">;
  needsHumanReview: boolean;
  reviewNotes: string[];
  /** Cents, despite the name; "merchant" once the seller saved it. */
  suggestedPriceUsd?: number | null;
  priceSetBy?: string | null;
  freshness?: "current" | "price_changed" | "stale";
}

interface InventoryBreakdown {
  onHand: number;
  reserved: number;
  available: number;
  safetyBuffer: number;
  sellableByChannel: Record<string, number>;
}

interface DynamicPrice {
  recommendedPriceUsd: number;
  netMarginRatio: number;
  costMarkupRatio: number;
  fxRateUsdPerJpy: number;
  /** Set only when neither this product nor the tenant has an explicit target-margin
   *  override -- see computeLearnedTargetMargin (@ai-ec/core) and admin-api's
   *  resolveLearnedMarginRatio. Null whenever a merchant's own deliberate setting was used
   *  instead, so this UI only ever explains a number it actually personalized. */
  marginBaselineSource: "tenant_history" | "fallback_default" | null;
  marginAdjustmentReason: string | null;
}

const MARGIN_BASELINE_LABEL: Record<string, string> = {
  tenant_history: "過去の販売実績から学習した利益率を基準にしています",
  fallback_default: "初期設定の利益率を基準にしています(販売実績が増えると自動で学習します)",
};

interface CustomsRiskFlag {
  category: string;
  matchedKeyword: string;
  labelJa: string;
  reasonJa: string;
}

interface CustomsRiskResult {
  flags: CustomsRiskFlag[];
  hasRisk: boolean;
}

function ProductDetailInner() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const id = searchParams.get("id");

  const [product, setProduct] = useState<ProductMasterRow | null>(null);
  const [listings, setListings] = useState<ChannelListing[]>([]);
  const [draft, setDraft] = useState<AiListingDraft | null>(null);
  const [inventory, setInventory] = useState<InventoryBreakdown | null>(null);
  const [dynamicPrice, setDynamicPrice] = useState<DynamicPrice | null>(null);
  const [profit, setProfit] = useState<ProfitPreviewData | null>(null);
  const [customsRisk, setCustomsRisk] = useState<CustomsRiskResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [edits, setEdits] = useState<Record<string, string>>({});
  const [savingDraft, setSavingDraft] = useState(false);
  const [missingAspects, setMissingAspects] = useState<string[] | null>(null);
  const [conditionCheck, setConditionCheck] = useState<ConditionCheck | null>(null);
  const [checkingPreflight, setCheckingPreflight] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approved, setApproved] = useState(false);

  const [costJpyInput, setCostJpyInput] = useState("");
  const [savingCost, setSavingCost] = useState(false);
  const [shippingUsdInput, setShippingUsdInput] = useState("");
  const [marginPctInput, setMarginPctInput] = useState("");
  const [savingPricing, setSavingPricing] = useState(false);

  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticsLoaded, setDiagnosticsLoaded] = useState(false);
  const [otherNames, setOtherNames] = useState<string[]>([]);
  const [hold, setHold] = useState<{ reasons: string[] } | null>(null);
  const [safetyStock, setSafetyStock] = useState<SafetyStockRecommendation | null>(null);
  const [syncTrace, setSyncTrace] = useState<SyncTraceEntry[] | null>(null);
  const [reconstructPreview, setReconstructPreview] = useState<ReconstructPreview | null>(null);
  const [checkingReconstruct, setCheckingReconstruct] = useState(false);
  const [applyingReconstruct, setApplyingReconstruct] = useState(false);

  /** An edit just saved is having the English written again. */
  const [redrafting, setRedrafting] = useState(false);
  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [detail, breakdown] = await Promise.all([
        apiGet<{ product: ProductMasterRow; listings: ChannelListing[]; draft: AiListingDraft | null; hold?: { reasons: string[] } | null; otherProductNames?: string[] }>(
          `/admin/products/${id}`,
        ),
        apiGet<InventoryBreakdown | null>(`/admin/products/${id}/inventory-breakdown`).catch(() => null),
      ]);
      setProduct(detail.product);
      setListings(detail.listings);
      setDraft(detail.draft);
      setHold(detail.hold ?? null);
      setOtherNames(detail.otherProductNames ?? []);
      setInventory(breakdown);
      setCostJpyInput(detail.product.costJpy !== null ? String(detail.product.costJpy) : "");
      setShippingUsdInput(detail.product.shippingCostUsdCents !== null ? (detail.product.shippingCostUsdCents / 100).toString() : "");
      setMarginPctInput(
        detail.product.targetMarginBasisPoints !== null ? (detail.product.targetMarginBasisPoints / 100).toString() : "",
      );
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (!id) return;
    apiGet<{ orders: OrderSummary[] }>(`/admin/products/${id}/orders`)
      .then((res) => setOrders(res.orders))
      .catch(() => setOrders(null));
  }, [id]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  useEffect(() => {
    if (!id || !draft) return;
    apiGet<DynamicPrice>(`/admin/products/${id}/dynamic-price`)
      .then(setDynamicPrice)
      .catch(() => setDynamicPrice(null));
    apiGet<ProfitPreviewData>(`/admin/products/${id}/profit-preview`)
      .then(setProfit)
      .catch(() => setProfit(null));
  }, [id, draft]);

  useEffect(() => {
    if (!id) return;
    apiGet<CustomsRiskResult>(`/admin/products/${id}/customs-risk`)
      .then(setCustomsRisk)
      .catch(() => setCustomsRisk(null));
  }, [id]);

  const mergedSpecifics = useMemo(() => ({ ...(draft?.itemSpecifics ?? {}), ...edits }), [draft, edits]);
  const editedKeys = useMemo(() => Object.keys(edits).filter((k) => edits[k] !== (draft?.itemSpecifics[k] ?? "")), [edits, draft]);
  const sendCents = draft ? priceToSendCents(draft, profit) : null;
  const hasPendingEdits = editedKeys.length > 0;

  async function saveDraft() {
    if (!id || !hasPendingEdits) return;
    setSavingDraft(true);
    try {
      const payload: Record<string, string> = {};
      for (const k of editedKeys) payload[k] = edits[k];
      const res = await apiPost<{ itemSpecifics: Record<string, string | null> }>(`/admin/products/${id}/draft-item-specifics`, {
        itemSpecifics: payload,
      });
      setDraft((d) => (d ? { ...d, itemSpecifics: res.itemSpecifics } : d));
      setEdits({});
      notify("下書きを保存しました。", "success");
    } catch (err) {
      notify(`下書きの保存に失敗しました: ${(err as Error).message}`);
    } finally {
      setSavingDraft(false);
    }
  }

  async function savePurchaseCost() {
    if (!id) return;
    const costJpy = Number(costJpyInput);
    if (!Number.isFinite(costJpy) || costJpy < 0) {
      notify("仕入原価には0以上の数値を入力してください。");
      return;
    }
    setSavingCost(true);
    try {
      await apiPost(`/admin/products/${id}/purchase-info`, { costJpy });
      notify("仕入原価を保存しました。", "success");
      setProduct((p) => (p ? { ...p, costJpy } : p));
    } catch (err) {
      notify(`仕入原価の保存に失敗しました: ${(err as Error).message}`);
    } finally {
      setSavingCost(false);
    }
  }

  async function savePricingConfig() {
    if (!id) return;
    const shippingCostUsd = shippingUsdInput.trim() === "" ? null : Number(shippingUsdInput);
    const targetMarginRatio = marginPctInput.trim() === "" ? null : Number(marginPctInput) / 100;
    if (
      (shippingCostUsd !== null && !Number.isFinite(shippingCostUsd)) ||
      (targetMarginRatio !== null && !Number.isFinite(targetMarginRatio))
    ) {
      notify("送料・目標利益率には数値を入力してください。");
      return;
    }
    setSavingPricing(true);
    try {
      await apiPost(`/admin/products/${id}/pricing-config`, { shippingCostUsd, targetMarginRatio });
      notify("価格設定を保存しました。", "success");
      const price = await apiGet<DynamicPrice>(`/admin/products/${id}/dynamic-price`).catch(() => null);
      if (price) setDynamicPrice(price);
    } catch (err) {
      notify(`価格設定の保存に失敗しました: ${(err as Error).message}`);
    } finally {
      setSavingPricing(false);
    }
  }

  async function loadDiagnostics() {
    if (!id || diagnosticsLoaded) return;
    setDiagnosticsLoaded(true);
    const [safety, trace] = await Promise.all([
      apiGet<SafetyStockRecommendation>(`/admin/products/${id}/dynamic-safety-stock?channel=ebay`).catch(() => null),
      apiGet<{ entries: SyncTraceEntry[] }>(`/admin/products/${id}/sync-trace?limit=20`).catch(() => null),
    ]);
    setSafetyStock(safety);
    setSyncTrace(trace?.entries ?? null);
  }

  async function checkReconstruct() {
    if (!id) return;
    setCheckingReconstruct(true);
    try {
      const preview = await apiGet<ReconstructPreview>(`/admin/products/${id}/reconstruct-inventory`);
      setReconstructPreview(preview);
    } catch (err) {
      notify(`在庫の再構築チェックに失敗しました: ${(err as Error).message}`);
    } finally {
      setCheckingReconstruct(false);
    }
  }

  async function applyReconstruct() {
    if (!id) return;
    setApplyingReconstruct(true);
    try {
      const result = await apiPost<ReconstructPreview & { applied: boolean }>(`/admin/products/${id}/reconstruct-inventory`);
      setReconstructPreview(result);
      notify(result.applied ? "在庫を再構築しました。" : "差分がなかったため、変更はありませんでした。", "success");
      await load();
    } catch (err) {
      notify(`在庫の再構築に失敗しました: ${(err as Error).message}`);
    } finally {
      setApplyingReconstruct(false);
    }
  }

  async function reviewBeforeApproval() {
    if (!id) return;
    // Save any pending item-specifics edits first so the preflight check (and the eventual
    // approval) is evaluated against exactly what's about to be submitted, not a stale draft.
    if (hasPendingEdits) await saveDraft();
    setCheckingPreflight(true);
    try {
      const res = await apiGet<{ missingAspects: string[]; condition?: ConditionCheck | null }>(`/admin/products/${id}/preflight-check`);
      setMissingAspects(res.missingAspects);
      setConditionCheck(res.condition ?? null);
      setConfirming(true);
    } catch (err) {
      notify(`確認に失敗しました: ${(err as Error).message}`);
    } finally {
      setCheckingPreflight(false);
    }
  }

  async function approve() {
    if (!id || approving) return; // guards against a double click firing two approvals
    setApproving(true);
    try {
      await apiPost(`/admin/products/${id}/approve-ebay-listing`);
      setApproved(true);
      notify("eBayへの出品を承認しました。", "success");
    } catch (err) {
      notify(`承認に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setApproving(false);
    }
  }

  if (!id) {
    return (
      <>
        <Topbar />
        <div className="page">
          <EmptyStateBlock>商品IDが指定されていません。商品マスターから開き直してください。</EmptyStateBlock>
        </div>
      </>
    );
  }

  return (
    <>
      <Topbar />
      <div className="page">
        <div className="page-header">
          <div>
            <button type="button" className="button secondary" onClick={() => router.push("/products")}>
              ← 商品マスターへ戻る
            </button>
          </div>
        </div>

        {!ready || loading ? (
          <SkeletonRows />
        ) : loadError ? (
          <EmptyStateBlock>
            読み込みに失敗しました: {loadError}
            <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={() => load()}>
              再試行
            </button>
          </EmptyStateBlock>
        ) : !product || product.id !== id ? (
          <EmptyStateBlock>商品が見つかりませんでした。</EmptyStateBlock>
        ) : (
          <div className="detail-doc">
            {customsRisk?.hasRisk && (
              <section className="card card-pad">
                <div className="order-margin-alert">
                  海外発送時に注意が必要な可能性があります
                  {customsRisk.flags.map((flag) => (
                    <p key={flag.category}>
                      ・{flag.labelJa}(該当ワード: 「{flag.matchedKeyword}」) — {flag.reasonJa}
                    </p>
                  ))}
                  <p>
                    ※これはタイトル・商品説明・素材欄のキーワードを機械的に検出した簡易チェックです。法的な判断ではありません。実際に発送可能か、送り先の国の規制もあわせてご確認ください。
                  </p>
                </div>
              </section>
            )}

            {/* 1. 商品写真 */}
            <section className="card card-pad">
              <ProductPhotos images={product.images} title={product.title} />
              <ProductPhotoOrder
                key={product.images.join("|")}
                productId={product.id}
                images={product.images}
                place={photoEditPlace(product, listings.some((l) => l.channel === "base" && l.status === "published" && Boolean(l.externalId)))}
                ebayPublished={listings.some((l) => l.channel === "ebay" && l.status === "published" && Boolean(l.externalId))}
                onSaved={(message, ok) => {
                  notify(message, ok ? "success" : undefined);
                  void load();
                }}
              />
            </section>

            {/* 2. 元の商品情報 */}
            <section className="card card-pad">
              <div className="section-eyebrow">{product.sku.startsWith("app-") ? "商品情報(このサービスで管理)" : "元の商品情報(BASE)"}</div>
              <h2 style={{ margin: "0.3rem 0" }}>{product.title}</h2>
              <dl className="kv-list">
                <div>
                  <dt>SKU</dt>
                  <dd>{product.sku}</dd>
                </div>
                <div>
                  <dt>価格</dt>
                  <dd>¥{product.priceJpy.toLocaleString()}</dd>
                </div>
                <div>
                  <dt>ブランド</dt>
                  <dd>{product.brand ?? "未設定"}</dd>
                </div>
                <div>
                  <dt>素材</dt>
                  <dd>{product.material ?? "未設定"}</dd>
                </div>
                <div>
                  <dt>サイズ</dt>
                  <dd>{product.sizeLabel ?? "未設定"}</dd>
                </div>
              </dl>
              {product.descriptionJa && (
                <p style={{ marginTop: "0.6rem", fontSize: "0.85rem", color: "var(--fg-muted)", whiteSpace: "pre-wrap" }}>
                  {product.descriptionJa}
                </p>
              )}
            </section>

            {/* Siblings with the same key are drawn twice by React: each panel's key names it. */}
            <ProductEditPanel
              key={`edit-${product.id}`}
              product={product}
              draft={draft}
              ebayPublished={listings.some((l) => l.channel === "ebay" && l.status === "published" && Boolean(l.externalId))}
              baseListed={listings.some((l) => l.channel === "base" && l.status === "published" && Boolean(l.externalId))}
              stock={inventory?.onHand ?? null}
              onSaved={(message, ok, redrafting) => {
                notify(message, ok ? "success" : undefined);
                setRedrafting(redrafting === true);
                void load();
              }}
            />

            {/* 仕入原価・価格設定(利益計算のもとになる値) */}
            <section className="card card-pad">
              <div className="section-eyebrow">仕入原価・価格設定</div>
              <p style={{ fontSize: "0.78rem", color: "var(--fg-subtle)", marginTop: "0.2rem" }}>
                コマース統合・注文管理での利益計算に使われます。未入力の項目はプラットフォーム標準値で計算されます。
              </p>
              <div className="specifics-grid" style={{ marginTop: "0.6rem" }}>
                <label className="specifics-field">
                  <span>仕入原価(JPY)</span>
                  <input type="text" inputMode="numeric" value={costJpyInput} onChange={(e) => setCostJpyInput(e.target.value)} />
                </label>
                <label className="specifics-field">
                  <span>送料(USD・任意)</span>
                  <input type="text" inputMode="decimal" value={shippingUsdInput} onChange={(e) => setShippingUsdInput(e.target.value)} />
                </label>
                <label className="specifics-field">
                  <span>目標利益率(%・任意)</span>
                  <input type="text" inputMode="decimal" value={marginPctInput} onChange={(e) => setMarginPctInput(e.target.value)} />
                </label>
              </div>
              <BaseSaleProfit productId={product.id} reloadKey={`${product.costJpy ?? ""}:${product.priceJpy}`} />
              {product.purchasedAt && (
                <p style={{ fontSize: "0.76rem", color: "var(--fg-subtle)", marginTop: "0.4rem" }}>
                  最終記録日: {new Date(product.purchasedAt).toLocaleDateString("ja-JP")}
                </p>
              )}
              <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.6rem" }}>
                <button type="button" className="secondary" onClick={() => void savePurchaseCost()} disabled={savingCost}>
                  {savingCost ? "保存中..." : "仕入原価を保存"}
                </button>
                <button type="button" className="secondary" onClick={() => void savePricingConfig()} disabled={savingPricing}>
                  {savingPricing ? "保存中..." : "価格設定を保存"}
                </button>
              </div>
            </section>

            {orders && orders.length > 0 && (
              <section className="card card-pad">
                <div className="section-eyebrow" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span>注文履歴({orders.length}件)</span>
                  <Link href="/orders" className="reconnect-link" style={{ fontSize: "0.78rem" }}>
                    注文管理を開く
                  </Link>
                </div>
                <div style={{ marginTop: "0.5rem" }}>
                  {orders.slice(0, 5).map((o) => (
                    <div key={o.id} className="dashboard-sync-row">
                      <span>
                        {o.channel.toUpperCase()} ・ {o.externalOrderId} ・ 数量{o.quantity}
                      </span>
                      <span className="badge">{o.status}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Outside the draft block: a linked listing that was already on eBay has no draft. */}
            {listings.some((l) => l.channel === "ebay" && l.status === "published") && (
              <section className="card card-pad">
                <WatcherOffer key={product.id} productId={product.id} />
              </section>
            )}

            <ReplenishmentPlanner key={`replenish-${product.id}`} productId={product.id} available={inventory?.available ?? null} archived={product.status === "archived"} />
            <ProductSlotActions
              productId={product.id}
              status={product.status}
              available={inventory?.available ?? null}
              onDone={(message, leftPage) => {
                notify(message, "success");
                if (leftPage) router.push("/products/select/");
                else void load();
              }}
            />

            {!draft && product.sourceChannel === "base" && product.status !== "archived" ? (
              <MakeEnglishDraft productId={product.id} held={hold !== null} onReady={() => void load()} />
            ) : !draft ? (
              <EmptyStateBlock>この商品の英語の出品文は、まだ作成されていません。</EmptyStateBlock>
            ) : (
              <>
                {draft.freshness === "stale" && !listings.some((l) => l.channel === "ebay" && l.status === "published") && (
                  <MakeEnglishDraft
                    key={String(redrafting)}
                    productId={product.id}
                    held={hold !== null}
                    outdated
                    making={redrafting}
                    onReady={() => {
                      setRedrafting(false);
                      void load();
                    }}
                  />
                )}
                {/* 3. 英語タイトル・説明(AI生成) */}
                <section className="card card-pad">
                  <div className="section-eyebrow">eBay に出す英語のタイトルと説明</div>
                  <p style={{ fontSize: "0.78rem", color: "var(--fg-subtle)", marginTop: "0.2rem" }}>
                    タイトル・説明文は上の「商品を編集」から直せます。手で直した英語は、日本語の商品名・説明が変わるまで、作り直しで消えません。
                  </p>
                  <h3 style={{ marginBottom: "0.4rem" }}>{draft.titleEn}</h3>
                  <div
                    className="ai-description-preview"
                    dangerouslySetInnerHTML={{ __html: sanitizeDraftHtml(draft.descriptionHtmlEn) }}
                  />
                </section>

                {/* 4 + 5. item specifics + 未確認・不足項目 */}
                <section className="card card-pad">
                  <div className="section-eyebrow">商品の詳細項目（直せます）</div>
                  <div className="specifics-grid">
                    {[...new Set([...(missingAspects ?? []), ...Object.keys(mergedSpecifics)])].map((key) => (
                      <label key={key} className="specifics-field">
                        <span>{aspectLabel(key)}</span>
                        <input
                          type="text"
                          value={mergedSpecifics[key] ?? ""}
                          placeholder="未入力"
                          onChange={(e) => setEdits((s) => ({ ...s, [key]: e.target.value }))}
                        />
                      </label>
                    ))}
                  </div>

                  <DraftChecks draft={draft} specifics={mergedSpecifics} />
                </section>

                {/* 6. eBay価格と見込み利益 */}
                <section className="card card-pad">
                  <div className="section-eyebrow">eBay価格と見込み利益</div>
                  {profit && sendCents !== null ? (
                    <>
                      <div className="detail-metric-value">約${(sendCents / 100).toFixed(2)}</div>
                      <TakeHomeLine preview={profit} priceInput={(sendCents / 100).toFixed(2)} />
                      {product.status === "ai_generated" && (
                        <p className="inventory-detail-hint">
                          {draft.priceSetBy === "merchant" ? "手で決めた値段です。" : "「利益の設定」から計算した値段です。"}
                          <Link href={`/drafts/?id=${product.id}`}>値段を変える（確認待ち）</Link>
                        </p>
                      )}
                    </>
                  ) : profit && !profit.ok && !dynamicPrice ? (
                    <TakeHomeLine preview={profit} priceInput="" />
                  ) : dynamicPrice ? (
                    <div className="detail-metric-grid">
                      <div className="detail-metric">
                        <div className="detail-metric-value">${dynamicPrice.recommendedPriceUsd.toFixed(2)}</div>
                        <div className="detail-metric-label">AI提案価格</div>
                      </div>
                      <div className="detail-metric">
                        <div className="detail-metric-value">{(dynamicPrice.netMarginRatio * 100).toFixed(1)}%</div>
                        <div className="detail-metric-label">見込み利益率(価格に対する比率)</div>
                      </div>
                    </div>
                  ) : (
                    <p style={{ color: "var(--fg-subtle)", fontSize: "0.85rem" }}>値段をまだ計算できません。<Link href="/billing/?tab=pricing">「請求・設定」の「価格設定」</Link>で、手数料と利益を決めてください。</p>
                  )}
                  {sendCents === null && dynamicPrice?.marginBaselineSource && (
                    <p style={{ fontSize: "0.8rem", color: "var(--fg-subtle)" }}>
                      {MARGIN_BASELINE_LABEL[dynamicPrice.marginBaselineSource]}
                      {dynamicPrice.marginAdjustmentReason && dynamicPrice.marginAdjustmentReason !== "調整なし"
                        ? ` ${dynamicPrice.marginAdjustmentReason}。`
                        : ""}
                    </p>
                  )}
                  <p style={{ fontSize: "0.76rem", color: "var(--fg-subtle)" }}>
                    為替レート・eBay手数料・送料をもとに算出した見込み値です。確定した利益ではありません。
                  </p>
                </section>

                {/* 7. 在庫と出品先 */}
                <section className="card card-pad">
                  <div className="section-eyebrow">在庫と出品先</div>
                  {inventory && (
                    <p style={{ fontSize: "0.88rem" }}>
                      手持在庫 {inventory.onHand}点 ・ 引当 {inventory.reserved}点 ・{" "}
                      {Object.entries(inventory.sellableByChannel)
                        .map(([ch, qty]) => `${ch.toUpperCase()}販売可 ${qty}点`)
                        .join(" / ")}
                    </p>
                  )}
                  <ul className="channel-status-list">
                    {channelStatusList(listings, { hold, hasDraft: draft !== null }).map((v) => (
                      <li key={v.site}>
                        <span className={`badge ${v.tone === "ok" ? "ok" : v.tone === "bad" ? "error" : "warn"}`}>{v.site}</span> {v.label}
                        {v.detail && (
                          <span className="inventory-detail-hint">
                            {" "}
                            — <RefusalText text={v.detail} />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {listings.some((l) => l.channel === "ebay" && l.externalId) && <EbayPageLink productId={product.id} />}
                </section>

                {/* 診断ツール: 在庫・同期の状態を掘り下げて確認する(通常は開く必要なし) */}
                <section className="card card-pad">
                  <button
                    type="button"
                    className="ghost"
                    style={{ width: "100%", justifyContent: "space-between", padding: 0 }}
                    onClick={() => {
                      const next = !diagnosticsOpen;
                      setDiagnosticsOpen(next);
                      if (next) void loadDiagnostics();
                    }}
                  >
                    <span className="section-eyebrow">診断ツール(在庫・同期の詳細)</span>
                    <ChevronIcon style={{ transform: diagnosticsOpen ? "rotate(180deg)" : undefined }} />
                  </button>

                  {diagnosticsOpen && (
                    <div style={{ marginTop: "0.9rem" }}>
                      {!diagnosticsLoaded ? (
                        <p style={{ fontSize: "0.85rem", color: "var(--fg-subtle)" }}>読み込み中...</p>
                      ) : (
                        <>
                          <div className="detail-metric-grid">
                            <div className="detail-metric">
                              <div className="detail-metric-value">{safetyStock?.recommendedBuffer ?? "—"}</div>
                              <div className="detail-metric-label">推奨安全在庫バッファ(eBay)</div>
                            </div>
                          </div>

                          <div className="section-eyebrow" style={{ marginTop: "1rem" }}>在庫の再構築</div>
                          <p style={{ fontSize: "0.78rem", color: "var(--fg-subtle)", marginTop: "0.2rem" }}>
                            イベント履歴から在庫数を再計算し、現在値とのズレがないか確認します。書き込みは「適用」を押すまで行われません。
                          </p>
                          {reconstructPreview && (
                            <p style={{ fontSize: "0.85rem", marginTop: "0.4rem" }}>
                              現在値 {reconstructPreview.currentQuantity} / 再計算値 {reconstructPreview.reconstructedQuantity}
                              {reconstructPreview.drifted ? (
                                <span className="badge warn" style={{ marginLeft: "0.5rem" }}>ズレあり</span>
                              ) : (
                                <span className="badge ok" style={{ marginLeft: "0.5rem" }}>一致</span>
                              )}
                            </p>
                          )}
                          <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem" }}>
                            <button type="button" className="secondary" onClick={() => void checkReconstruct()} disabled={checkingReconstruct}>
                              {checkingReconstruct ? "確認中..." : "差分を確認"}
                            </button>
                            {reconstructPreview?.drifted && (
                              <button type="button" onClick={() => void applyReconstruct()} disabled={applyingReconstruct}>
                                {applyingReconstruct ? "適用中..." : "再構築した値を適用"}
                              </button>
                            )}
                          </div>

                          <div className="section-eyebrow" style={{ marginTop: "1rem" }}>同期履歴(直近{syncTrace?.length ?? 0}件)</div>
                          {!syncTrace || syncTrace.length === 0 ? (
                            <p style={{ fontSize: "0.85rem", color: "var(--fg-subtle)" }}>記録がありません。</p>
                          ) : (
                            <div style={{ marginTop: "0.4rem" }}>
                              {syncTrace.map((entry, i) => (
                                <div key={i} className="recent-sync-item">
                                  <div>
                                    <div>{entry.summary}</div>
                                    <div className="recent-sync-time">{new Date(entry.occurredAt).toLocaleString("ja-JP")}</div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </section>

                {/* 8. 保存・確認・承認操作 */}
                {!approved && product.status === "ai_generated" && <OtherProduct names={otherNames} />}
                {!approved && product.status === "ai_generated" && <LastRefusal reason={lastEbayRefusal(listings)} />}
                {listings.some((l) => canRelistOnEbay(l, product.status)) ? (
                  <EbayEnded
                    key={product.id}
                    productId={product.id}
                    ended={listings.some((l) => l.channel === "ebay" && l.status === "delisted")}
                    reason={listings.find((l) => l.channel === "ebay")?.lastError ?? null}
                    available={inventory?.available ?? null}
                    condition={draft?.condition ?? null}
                    onConditionChange={(condition) => setDraft((d) => (d ? { ...d, condition } : d))}
                  />
                ) : product.status !== "ai_generated" ? (
                  <section className="card card-pad">
                    <p style={{ margin: 0 }}>
                      {product.status === "active" ? "この商品は、もう eBay に出ています。" : product.status === "archived" ? "この商品は、このサービスでの管理から外れています。" : "この商品は、まだ承認できません。英語の出品文ができると、ここから承認できます。"}
                    </p>
                  </section>
                ) : approved ? (
                  <section className="card card-pad">
                    <p style={{ margin: 0, color: "var(--success)" }}>✓ 承認しました。eBay に送っています。断られたときは、この画面と「確認待ち」に理由が出ます。</p>
                  </section>
                ) : confirming ? (
                  <section className="card card-pad">
                    <div className="section-eyebrow">最終確認</div>
                    <dl className="kv-list">
                      <div>
                        <dt>出品先</dt>
                        <dd>eBay</dd>
                      </div>
                      <div>
                        <dt>価格</dt>
                        <dd>{sendCents !== null ? `約$${(sendCents / 100).toFixed(2)}` : dynamicPrice ? `$${dynamicPrice.recommendedPriceUsd.toFixed(2)}` : "まだ計算できません"}</dd>
                      </div>
                      <div>
                        <dt>数量</dt>
                        <dd>{inventory ? `${inventory.available}点` : "—"}</dd>
                      </div>
                      {draft && (
                        <div>
                          <dt>商品の状態</dt>
                          <dd>{ebayConditionLabel(conditionCheck?.status === "ok" ? conditionCheck.send : draft.condition)}</dd>
                        </div>
                      )}
                      <div>
                        <dt>変更点</dt>
                        <dd>{editedKeys.length > 0 ? `詳細項目を${editedKeys.length}件変更` : "変更なし"}</dd>
                      </div>
                    </dl>
                    {draft && guessedAspects(draft.reviewNotes, mergedSpecifics).length > 0 && (
                      <p className="auth-error" role="alert">
                        推測で入れた内容です。実物と違うときは「修正に戻る」で直してください:{" "}
                        {guessedAspects(draft.reviewNotes, mergedSpecifics)
                          .map((g) => `${aspectWord(g.name)} ${guessWords(g)}`)
                          .join("、")}
                      </p>
                    )}
                    {conditionCheck && conditionCheck.status !== "ok" && draft ? (
                      <EbayConditionChoice
                        productId={product.id}
                        current={draft.condition}
                        check={conditionCheck}
                        onSaved={(condition) => {
                          setDraft((d) => (d ? { ...d, condition } : d));
                          void reviewBeforeApproval();
                        }}
                      />
                    ) : missingAspects && missingAspects.length > 0 ? (
                      <div className="auth-error">
                        以下の必須項目が未入力のため承認できません: {missingAspects.map(aspectWord).join("、")}
                      </div>
                    ) : (
                      <div className="page-actions">
                        <button type="button" className="secondary" onClick={() => setConfirming(false)} disabled={approving}>
                          修正に戻る
                        </button>
                        <button type="button" onClick={approve} disabled={approving}>
                          {approving ? "処理中..." : "承認する"}
                        </button>
                      </div>
                    )}
                  </section>
                ) : (
                  <div className="page-actions">
                    <button type="button" className="secondary" onClick={saveDraft} disabled={!hasPendingEdits || savingDraft}>
                      {savingDraft ? "保存中..." : "下書き保存"}
                    </button>
                    <button type="button" onClick={reviewBeforeApproval} disabled={checkingPreflight}>
                      {checkingPreflight ? "確認中..." : "内容を確認"}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function EmptyStateBlock({ children }: { children: React.ReactNode }) {
  return (
    <div className="table-wrapper" style={{ padding: "2rem", textAlign: "center", color: "var(--fg-subtle)" }}>
      {children}
    </div>
  );
}

export default function ProductDetailPage() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <ProductDetailInner />
    </Suspense>
  );
}
