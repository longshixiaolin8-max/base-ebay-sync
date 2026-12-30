"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { GoneFromBase } from "@/components/products/GoneFromBase";
import { ProductSlotActions } from "@/components/products/ProductSlotActions";
import { canRelistOnEbay, EbayEnded } from "@/components/products/EbayEnded";
import { MakeEnglishDraft } from "@/components/products/MakeEnglishDraft";
import { EbayPageLink } from "@/components/products/EbayPageLink";
import type { PriceChanged } from "@/lib/ebay-page";
import { ProductOrders } from "@/components/products/ProductOrders";
import { WatcherOffer } from "@/components/products/WatcherOffer";
import { ProductPhotos } from "@/components/products/ProductPhotos";
import { BaseSaleProfit } from "@/components/products/BaseSaleProfit";
import { stillInTextJa } from "@/components/drafts/still-in-text";
import { unsavedBeforeSend } from "@/components/products/unsaved-before-send";
import { NOTHING_KEPT, type KeptEdit } from "@/components/products/kept-edit";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { ProductEditPanel } from "@/components/products/ProductEditPanel";
import { ProductPhotoAdd } from "@/components/products/ProductPhotoAdd";
import type { PhotoStop } from "@/lib/photo-add-run";
import { photoEditPlace, ProductPhotoOrder } from "@/components/products/ProductPhotoOrder";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet, apiPost, apiErrorText, isDraftChanged } from "@/lib/api-client";
import { typedNumber } from "@/lib/typed-number";
import { ebayConditionLabel, type ConditionCheck } from "@/lib/ai-draft-copy";
import { DraftChecks, LastRefusal, OtherProduct, RefusalText } from "@/components/products/DraftChecks";
import { LiveDetailsSend } from "@/components/products/LiveDetailsSend";
import { ReservedPublish } from "@/components/drafts/PublishWhen";
import type { ScheduledPublish } from "@/components/drafts/types";
import { PriceReview } from "@/components/products/PriceReview";
import { priceFollowedNote, priceToSendCents } from "@/components/drafts/price-to-send";
import { TakeHomeLine, type ProfitPreviewData } from "@/components/drafts/ProfitPreview";
import { EbayConditionChoice } from "@/components/products/EbayConditionChoice";
import { guessedAspects, guessWords } from "@/components/drafts/guessed-aspects";
import { aspectLabel, aspectWord } from "@/lib/aspect-label";
import { sanitizeDraftHtml } from "@/lib/sanitize-html";
import { channelStatusList, lastEbayRefusal } from "@/lib/channel-status";
import { baseStateOf } from "@/lib/product-list";
import { useRequireAuth } from "@/lib/use-require-auth";
import { SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { ChevronIcon } from "@/components/icons";
import { ReplenishmentPlanner } from "@/components/inventory/ReplenishmentPlanner";
import { StockRebuildBox } from "@/components/inventory/StockRebuildBox";
import type { ProductOrder } from "@/lib/product-orders";
import { traceText } from "@/lib/inventory-copy";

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

interface ChannelListing {
  channel: string;
  status: string;
  externalId: string | null;
  /** When this service put it on eBay: null for one the seller made there and linked. */
  publishedAt?: string | null;
  lastSyncedAt: string | null;
  lastError?: string | null;
  lastSyncedPriceUsdCents?: number | null;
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
  sourcePriceJpy?: number | null;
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
}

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
  const [priceChanged, setPriceChanged] = useState<{ id: string; changed: PriceChanged | null } | null>(null);
  const onEbayPrice = useCallback((id: string, changed: PriceChanged | null) => setPriceChanged({ id, changed }), []);
  /** What stopped adding photos part way: kept here because the page reloads with the ones that went in. */
  const [photoStop, setPhotoStop] = useState<PhotoStop | null>(null);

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
  /** The three fields above as saved: reading the product again puts new values only where nothing was typed. */
  const savedCosts = useRef({ id: "", cost: "", shipping: "", margin: "" });
  const unsavedCosts =
    savedCosts.current.id === id &&
    (costJpyInput !== savedCosts.current.cost || shippingUsdInput !== savedCosts.current.shipping || marginPctInput !== savedCosts.current.margin);
  /** Text typed in the edit panel and not saved, kept while the panel is drawn anew. */
  const keptEdit = useRef<KeptEdit>(NOTHING_KEPT);
  useEffect(() => {
    keptEdit.current = NOTHING_KEPT;
  }, [id]);

  const [orders, setOrders] = useState<ProductOrder[] | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticsLoaded, setDiagnosticsLoaded] = useState(false);
  const [otherNames, setOtherNames] = useState<string[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledPublish | null>(null);
  const [hold, setHold] = useState<{ reasons: string[] } | null>(null);
  const [safetyStock, setSafetyStock] = useState<SafetyStockRecommendation | null>(null);
  const [syncTrace, setSyncTrace] = useState<SyncTraceEntry[] | null>(null);

  /** An edit just saved is having the English written again. */
  const [redrafting, setRedrafting] = useState(false);
  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [detail, breakdown] = await Promise.all([
        apiGet<{ product: ProductMasterRow; listings: ChannelListing[]; draft: AiListingDraft | null; hold?: { reasons: string[] } | null; otherProductNames?: string[]; scheduledPublish?: ScheduledPublish | null }>(
          `/admin/products/${id}`,
        ),
        apiGet<InventoryBreakdown | null>(`/admin/products/${id}/inventory-breakdown`).catch(() => null),
      ]);
      setProduct(detail.product);
      setListings(detail.listings);
      setScheduled(detail.scheduledPublish ?? null);
      setDraft(detail.draft);
      setHold(detail.hold ?? null);
      setOtherNames(detail.otherProductNames ?? []);
      setInventory(breakdown);
      const was = savedCosts.current;
      const now = {
        id,
        cost: detail.product.costJpy !== null ? String(detail.product.costJpy) : "",
        shipping: detail.product.shippingCostUsdCents !== null ? (detail.product.shippingCostUsdCents / 100).toString() : "",
        margin: detail.product.targetMarginBasisPoints !== null ? (detail.product.targetMarginBasisPoints / 100).toString() : "",
      };
      savedCosts.current = now;
      const typedOr = (saved: string, value: string) => (typed: string) => (was.id === id && typed !== saved ? typed : value);
      setCostJpyInput(typedOr(was.cost, now.cost));
      setShippingUsdInput(typedOr(was.shipping, now.shipping));
      setMarginPctInput(typedOr(was.margin, now.margin));
    } catch (err) {
      setLoadError(apiErrorText(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (!id) return;
    apiGet<{ orders: ProductOrder[] }>(`/admin/products/${id}/orders`)
      .then((res) => setOrders(res.orders))
      .catch(() => setOrders(null));
  }, [id]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  const hasDraft = draft !== null;
  const loadPrice = useCallback(() => {
    if (!id || !hasDraft) return;
    apiGet<DynamicPrice>(`/admin/products/${id}/dynamic-price`)
      .then(setDynamicPrice)
      .catch(() => setDynamicPrice(null));
    apiGet<ProfitPreviewData>(`/admin/products/${id}/profit-preview`)
      .then(setProfit)
      .catch(() => setProfit(null));
  }, [id, hasDraft]);
  useEffect(() => loadPrice(), [loadPrice, draft]);

  useEffect(() => {
    if (!id) return;
    apiGet<CustomsRiskResult>(`/admin/products/${id}/customs-risk`)
      .then(setCustomsRisk)
      .catch(() => setCustomsRisk(null));
  }, [id]);

  /** Shows what was saved. The server corrects the description along with it: kept as it was, the next edit of it sent the old words back to eBay. */
  const showSaved = (saved: { itemSpecifics?: Record<string, string | null>; condition?: string; descriptionHtmlEn?: string | null }) =>
    setDraft((d) =>
      d
        ? {
            ...d,
            itemSpecifics: saved.itemSpecifics ?? d.itemSpecifics,
            condition: saved.condition ?? d.condition,
            descriptionHtmlEn: saved.descriptionHtmlEn ?? d.descriptionHtmlEn,
          }
        : d,
    );

  const mergedSpecifics = useMemo(() => ({ ...(draft?.itemSpecifics ?? {}), ...edits }), [draft, edits]);
  const editedKeys = useMemo(() => Object.keys(edits).filter((k) => edits[k] !== (draft?.itemSpecifics[k] ?? "")), [edits, draft]);
  /** The shop has not saved its price settings: only then is the rate on this page used. */
  const noPriceSettings = profit !== null && !profit.ok && profit.reasons.includes("profit_policy_missing");
  /** Its listing on eBay, whose price is the one there and not the one a first listing would get. */
  const goneFromBase = product?.sourceChannel === "base" && product.status !== "archived" && baseStateOf(listings.find((l) => l.channel === "base")) === "gone";
  const onEbay = listings.find((l) => l.channel === "ebay" && l.status === "published" && Boolean(l.externalId));
  const sendCents = draft ? priceToSendCents(draft, profit) : null;
  const hasPendingEdits = editedKeys.length > 0;
  useUnsavedGuard(hasPendingEdits || unsavedCosts);

  /** False when it could not be saved, or when the English still names what was corrected. `next`: what to do now. */
  async function saveDraft(next = ""): Promise<boolean> {
    if (!id || !hasPendingEdits) return true;
    setSavingDraft(true);
    try {
      const payload: Record<string, string> = {};
      for (const k of editedKeys) payload[k] = edits[k];
      const res = await apiPost<{ itemSpecifics: Record<string, string | null>; descriptionHtmlEn?: string | null; stillInText?: string[] }>(`/admin/products/${id}/draft-item-specifics`, {
        itemSpecifics: payload,
      });
      showSaved(res);
      // What was typed on while saving stays.
      setEdits((now) => Object.fromEntries(Object.entries(now).filter(([k, v]) => payload[k] !== v)));
      const left = res.stillInText ?? [];
      notify(left.length > 0 ? `保存しました。${stillInTextJa(left)}` : `直した内容を保存しました。${next}`, left.length > 0 ? undefined : "success");
      return left.length === 0;
    } catch (err) {
      notify(`直した内容を保存できませんでした: ${apiErrorText(err)}`);
      return false;
    } finally {
      setSavingDraft(false);
    }
  }

  async function savePurchaseCost() {
    if (!id) return;
    const costJpy = typedNumber(costJpyInput);
    if (costJpy === "invalid") {
      notify("仕入れ値は、0以上の数字で入れてください。");
      return;
    }
    setSavingCost(true);
    try {
      await apiPost(`/admin/products/${id}/purchase-info`, { costJpy });
      notify(costJpy === null ? "仕入れ値を未入力に戻しました。" : "仕入れ値を保存しました。", "success");
      savedCosts.current.cost = costJpyInput;
      setProduct((p) => (p ? { ...p, costJpy } : p));
      loadPrice();
    } catch (err) {
      notify(`仕入れ値の保存に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setSavingCost(false);
    }
  }

  async function savePricingConfig() {
    if (!id) return;
    const shippingCostUsd = typedNumber(shippingUsdInput);
    const marginPct = typedNumber(marginPctInput);
    if (shippingCostUsd === "invalid" || marginPct === "invalid") {
      notify(noPriceSettings ? "送料と上乗せする割合は、0以上の数字で入れてください。" : "送料は、0以上の数字で入れてください。");
      return;
    }
    const targetMarginRatio = marginPct === null ? null : marginPct / 100;
    setSavingPricing(true);
    try {
      await apiPost(`/admin/products/${id}/pricing-config`, { shippingCostUsd, ...(noPriceSettings ? { targetMarginRatio } : {}) });
      savedCosts.current.shipping = shippingUsdInput;
      if (noPriceSettings) savedCosts.current.margin = marginPctInput;
      notify("送料を保存しました。", "success");
      loadPrice();
    } catch (err) {
      notify(`保存できませんでした: ${apiErrorText(err)}`);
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

  /** eBay gets what is saved: nothing goes on while something else stands on the screen. */
  async function allSaved(next = ""): Promise<boolean> {
    const stop = unsavedBeforeSend(keptEdit.current, unsavedCosts);
    if (stop) notify(stop);
    return !stop && (await saveDraft(next));
  }

  async function reviewBeforeApproval(next = "") {
    if (!id) return;
    if (!(await allSaved(next))) {
      setConfirming(false);
      return;
    }
    setCheckingPreflight(true);
    try {
      const res = await apiGet<{ missingAspects: string[]; condition?: ConditionCheck | null }>(`/admin/products/${id}/preflight-check`);
      setMissingAspects(res.missingAspects);
      setConditionCheck(res.condition ?? null);
      setConfirming(true);
    } catch (err) {
      notify(`確認に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setCheckingPreflight(false);
    }
  }

  async function approve() {
    if (!id || approving) return; // guards against a double click firing two approvals
    // Typed on after the confirmation opened: saved, checked and confirmed anew.
    if (hasPendingEdits || unsavedBeforeSend(keptEdit.current, unsavedCosts)) return reviewBeforeApproval("もう一度確かめて、「承認する」を押してください。");
    setApproving(true);
    try {
      await apiPost(`/admin/products/${id}/approve-ebay-listing`, draft ? { draftId: draft.id } : {});
      setApproved(true);
      notify("eBayへの出品を承認しました。", "success");
    } catch (err) {
      notify(isDraftChanged(err) ? apiErrorText(err) : `承認に失敗しました: ${apiErrorText(err)}`);
      if (isDraftChanged(err)) {
        setConfirming(false);
        void load();
      }
    } finally {
      setApproving(false);
    }
  }

  if (!id) {
    return (
      <>
        <Topbar />
        <div className="page">
          <EmptyStateBlock>どの商品か分かりませんでした。「商品」から開き直してください。</EmptyStateBlock>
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
              ← 商品の一覧へ戻る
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

            {goneFromBase && (
              <GoneFromBase
                key={`gone-${product.id}`}
                productId={product.id}
                title={product.title}
                onEbay={onEbay !== undefined && (inventory?.onHand ?? 0) > 0}
                onDone={(message) => {
                  notify(message, "success");
                  void load();
                }}
              />
            )}

            {/* 1. 商品写真 */}
            <section className="card card-pad">
              <ProductPhotos images={product.images} title={product.title} />
              <ProductPhotoAdd
                productId={product.id}
                stop={photoStop?.productId === product.id ? photoStop : null}
                images={product.images}
                place={photoEditPlace(product, listings.some((l) => l.channel === "base" && l.status === "published" && Boolean(l.externalId)))}
                ebayPublished={listings.some((l) => l.channel === "ebay" && l.status === "published" && Boolean(l.externalId))}
                onEnd={({ added, message, stop, images }) => {
                  setPhotoStop(stop);
                  if (message) notify(message, "success");
                  if (added > 0 || images.join() !== product.images.join()) void load();
                }}
              />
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
                  <dt>商品番号</dt>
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
              sellersOwnOnEbay={onEbay?.publishedAt === null}
              baseGone={goneFromBase}
              baseListed={listings.some((l) => l.channel === "base" && l.status === "published" && Boolean(l.externalId))}
              stock={inventory?.onHand ?? null}
              kept={keptEdit}
              onReread={() => void load()}
              onSaved={(message, ok, redrafting) => {
                notify(message, ok ? "success" : undefined);
                setRedrafting(redrafting === true);
                void load();
              }}
            />

            {/* 仕入れ値・価格設定(利益計算のもとになる値) */}
            <section className="card card-pad">
              <div className="section-eyebrow">仕入れ値と送料</div>
              <p style={{ fontSize: "0.78rem", color: "var(--fg-subtle)", marginTop: "0.2rem" }}>
                「利益と売れ行き」と「注文」での利益の計算に使われます。仕入れ値を入れないと、注文の利益は仕入れの分を引かずに出ます(もう売れた注文には、「注文」の画面で入れてください)。送料が空のときは、「価格設定」に入れた送料を使います。
              </p>
              <div className="specifics-grid" style={{ marginTop: "0.6rem" }}>
                <label className="specifics-field">
                  <span>仕入れ値(円)</span>
                  <input type="text" inputMode="numeric" value={costJpyInput} onChange={(e) => setCostJpyInput(e.target.value)} />
                </label>
                <label className="specifics-field">
                  <span>海外への送料(ドル・任意)</span>
                  <input type="text" inputMode="decimal" value={shippingUsdInput} onChange={(e) => setShippingUsdInput(e.target.value)} />
                </label>
                {noPriceSettings && (
                  <label className="specifics-field">
                    <span>上乗せする割合(%・任意)</span>
                    <input type="text" inputMode="decimal" value={marginPctInput} onChange={(e) => setMarginPctInput(e.target.value)} />
                  </label>
                )}
              </div>
              <BaseSaleProfit productId={product.id} reloadKey={`${product.costJpy ?? ""}:${product.priceJpy}`} />
              {product.purchasedAt && (
                <p style={{ fontSize: "0.76rem", color: "var(--fg-subtle)", marginTop: "0.4rem" }}>
                  最終記録日: {new Date(product.purchasedAt).toLocaleDateString("ja-JP")}
                </p>
              )}
              <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.6rem" }}>
                <button type="button" className="secondary" onClick={() => void savePurchaseCost()} disabled={savingCost}>
                  {savingCost ? "保存中..." : "仕入れ値を保存"}
                </button>
                <button type="button" className="secondary" onClick={() => void savePricingConfig()} disabled={savingPricing}>
                  {savingPricing ? "保存中..." : noPriceSettings ? "送料と割合を保存" : "送料を保存"}
                </button>
              </div>
            </section>

            <ProductOrders orders={orders ?? []} />

            {/* Outside the draft block: a linked listing that was already on eBay has no draft. */}
            {listings.some((l) => l.channel === "ebay" && l.status === "published") && (
              <section className="card card-pad">
                <WatcherOffer key={product.id} productId={product.id} />
              </section>
            )}

            <ReplenishmentPlanner key={`replenish-${product.id}`} productId={product.id} available={inventory?.available ?? null} archived={product.status === "archived"} />
            <ProductSlotActions
              productId={product.id}
              fromBase={product.sourceChannel === "base"}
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
                  <div className="section-eyebrow">商品の詳細項目{product.status === "archived" ? "" : "（直せます）"}</div>
                  <div className="specifics-grid">
                    {[...new Set([...(missingAspects ?? []), ...Object.keys(mergedSpecifics)])].map((key) => (
                      <label key={key} className="specifics-field">
                        <span>{aspectLabel(key)}</span>
                        <input
                          type="text"
                          value={mergedSpecifics[key] ?? ""}
                          placeholder="未入力"
                          readOnly={product.status === "archived"}
                          onChange={(e) => setEdits((s) => ({ ...s, [key]: e.target.value }))}
                        />
                      </label>
                    ))}
                  </div>

                  <DraftChecks draft={draft} specifics={mergedSpecifics} />
                  {product.status === "archived" || product.status === "ai_generated" ? null : onEbay ? (
                    <LiveDetailsSend
                      key={product.id}
                      productId={product.id}
                      itemSpecifics={draft.itemSpecifics}
                      edits={Object.fromEntries(editedKeys.map((k) => [k, edits[k]!]))}
                      condition={draft.condition}
                      onSaved={(saved) => {
                        showSaved(saved);
                        setEdits({});
                      }}
                      onMissing={setMissingAspects}
                    />
                  ) : (
                    hasPendingEdits && (
                      <button type="button" className="secondary" style={{ width: "100%" }} onClick={() => void saveDraft()} disabled={savingDraft}>
                        {savingDraft ? "保存中..." : "直した内容を保存"}
                      </button>
                    )
                  )}
                </section>

                {/* 6. eBay価格と見込み利益 */}
                <section className="card card-pad">
                  <div className="section-eyebrow">eBay価格と見込み利益</div>
                  {onEbay ? (
                    <PriceReview key={product.id} productId={product.id} listedUsdCents={onEbay.lastSyncedPriceUsdCents ?? null} changed={priceChanged?.id === product.id ? priceChanged.changed : null} />
                  ) : profit && sendCents !== null ? (
                    <>
                      <div className="detail-metric-value">約${(sendCents / 100).toFixed(2)}</div>
                      <TakeHomeLine preview={profit} priceInput={(sendCents / 100).toFixed(2)} />
                      {product.status === "ai_generated" && (
                        <p className="inventory-detail-hint">
                          {priceFollowedNote(draft, product.priceJpy, profit) ?? (draft.priceSetBy === "merchant" ? "手で決めた値段です。" : noPriceSettings ? "自動で入れた値段です。" : "「価格設定」の利益の決め方から計算した値段です。")}
                          <Link href={`/drafts/?id=${product.id}`}>値段を変える（確認待ち）</Link>
                        </p>
                      )}
                    </>
                  ) : profit && !profit.ok ? (
                    <>
                      <TakeHomeLine preview={profit} priceInput="" />
                      {noPriceSettings && dynamicPrice && (
                        <p className="inventory-detail-hint">
                          仕入れ値・手数料・送料から計算した目安は ${dynamicPrice.recommendedPriceUsd.toFixed(2)} です。
                          {product.status === "ai_generated" && <Link href={`/drafts/?id=${product.id}`}>値段を入れる（確認待ち）</Link>}
                        </p>
                      )}
                    </>
                  ) : (
                    <p style={{ color: "var(--fg-subtle)", fontSize: "0.85rem" }}>値段を読み込んでいます。しばらくしても出ないときは、画面を読み込み直してください。</p>
                  )}
                  {!onEbay && profit?.ok && (
                    <p style={{ fontSize: "0.76rem", color: "var(--fg-subtle)" }}>
                      為替レート・eBay手数料・送料をもとに算出した見込み値です。確定した利益ではありません。
                    </p>
                  )}
                </section>

                {/* 7. 在庫と出品先 */}
                <section className="card card-pad">
                  <div className="section-eyebrow">在庫と出品先</div>
                  {inventory && (
                    <p style={{ fontSize: "0.88rem" }}>
                      在庫 {inventory.onHand}点 ・ 注文が入って発送待ち {inventory.reserved}点 ・{" "}
                      {Object.entries(inventory.sellableByChannel)
                        .map(([ch, qty]) => `${ch === "ebay" ? "eBay" : ch.toUpperCase()} に出す数 ${qty}点`)
                        .join(" / ")}
                    </p>
                  )}
                  <ul className="channel-status-list">
                    {channelStatusList(listings, { hold, hasDraft: draft !== null, outdated: draft?.freshness === "stale" }).map((v) => (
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
                  {listings.some((l) => l.channel === "ebay" && l.externalId) && <EbayPageLink productId={product.id} onPrice={onEbayPrice} />}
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
                    <span className="section-eyebrow">在庫と記録をくわしく調べる(ふだんは開かなくて大丈夫です)</span>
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
                              <div className="detail-metric-label">eBay に出さず取り置く数のおすすめ</div>
                            </div>
                          </div>

                          <div className="section-eyebrow" style={{ marginTop: "1rem" }}>在庫を記録と照らし合わせる</div>
                          <StockRebuildBox productId={id} onNotify={notify} onApplied={load} />

                          <div className="section-eyebrow" style={{ marginTop: "1rem" }}>これまでの記録(新しい{syncTrace?.length ?? 0}件)</div>
                          {!syncTrace || syncTrace.length === 0 ? (
                            <p style={{ fontSize: "0.85rem", color: "var(--fg-subtle)" }}>記録がありません。</p>
                          ) : (
                            <div style={{ marginTop: "0.4rem" }}>
                              {syncTrace.map((entry, i) => (
                                <div key={i} className="recent-sync-item">
                                  <div>
                                    <div>{traceText(entry)}</div>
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
                {!approved && scheduled && (
                  <ReservedPublish
                    productId={product.id}
                    reserved={scheduled}
                    onCanceled={() => {
                      notify("予約を取り消しました。eBay には出ません。", "success");
                      void load();
                    }}
                  />
                )}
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
                    draftId={draft?.id ?? null}
                    unsaved={() => hasPendingEdits || unsavedBeforeSend(keptEdit.current, unsavedCosts) !== null}
                    saveFirst={allSaved}
                    onDraftChanged={(why) => {
                      notify(why);
                      void load();
                    }}
                    onConditionChange={showSaved}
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
                        <dd>{sendCents !== null ? `約$${(sendCents / 100).toFixed(2)}` : "まだ決まっていません"}</dd>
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
                        onSaved={(saved) => {
                          showSaved(saved);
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
                    <button type="button" className="secondary" onClick={() => void saveDraft()} disabled={!hasPendingEdits || savingDraft}>
                      {savingDraft ? "保存中..." : "下書き保存"}
                    </button>
                    <button type="button" onClick={() => void reviewBeforeApproval()} disabled={checkingPreflight}>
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
