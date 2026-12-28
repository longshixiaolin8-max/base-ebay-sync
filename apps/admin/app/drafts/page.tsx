"use client";

import type { AuditLogEntry } from "@ai-ec/core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { typedDollars } from "@/lib/typed-dollars";
import { draftPriceStop } from "@/components/drafts/draft-price";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { apiGet, apiPost, apiErrorText, isDraftChanged } from "@/lib/api-client";
import { aspectWord } from "@/lib/aspect-label";
import { lastEbayRefusal } from "@/lib/channel-status";
import { japanTimeText } from "@/lib/publish-schedule";
import { PHONE_QUERY, useIsPhone } from "@/lib/use-is-phone";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { PageHeader } from "@/components/ui/PageHeader";
import { Card } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { DraftListPanel } from "@/components/drafts/DraftListPanel";
import { stillInTextJa } from "@/components/drafts/still-in-text";
import { DraftEditorPanel } from "@/components/drafts/DraftEditorPanel";
import { DraftComparisonPanel } from "@/components/drafts/DraftComparisonPanel";
import { DraftHistoryPanel } from "@/components/drafts/DraftHistoryPanel";
import { ProductPhotoAdd } from "@/components/products/ProductPhotoAdd";
import type { PhotoStop } from "@/lib/photo-add-run";
import { photoEditPlace } from "@/components/products/photo-order";
import { SeoKeywordsEditor } from "@/components/drafts/SeoKeywordsEditor";
import { Fold } from "@/components/drafts/Fold";
import { HoldDetail, HoldsEstimateCallout, ListingHoldsPanel, useListingHolds } from "@/components/drafts/ListingHoldsPanel";
import { PhoneReviewList } from "@/components/drafts/PhoneReviewList";
import { neighbours, openReviewFromSearch, openReviewSearch, reviewRows, type OpenReview } from "@/components/drafts/review-list";
import type { ProfitPreviewData } from "@/components/drafts/ProfitPreview";
import type {
  AiListingDraftRow,
  ChannelListingRow,
  DraftListItem,
  DraftsKpi,
  InventoryBreakdown,
  PreflightCheck,
  ProductDetailRow,
  ScheduledPublish,
} from "@/components/drafts/types";

interface DraftDetail {
  /** What was done to it, newest first. Null when it could not be read. */
  history: AuditLogEntry[] | null;
  product: ProductDetailRow;
  listings: ChannelListingRow[];
  draft: AiListingDraftRow;
  otherProductNames?: string[];
  scheduledPublish?: ScheduledPublish | null;
}

function initialPrice(draft: AiListingDraftRow, profit: ProfitPreviewData | null): string {
  if (draft.priceSetBy === "merchant" && draft.suggestedPriceUsd != null) return (draft.suggestedPriceUsd / 100).toFixed(2);
  if (profit?.ok) return (profit.targetUsdCents / 100).toFixed(2);
  return draft.suggestedPriceUsd != null ? (draft.suggestedPriceUsd / 100).toFixed(2) : "";
}

export default function DraftsPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const isPhone = useIsPhone();
  const holds = useListingHolds(ready, notify);
  /** Phone only: the product on the screen; null shows the list. */
  const [open, setOpen] = useState<OpenReview | null>(null);
  const listScroll = useRef(0);

  const [drafts, setDrafts] = useState<DraftListItem[]>([]);
  const [kpi, setKpi] = useState<DraftsKpi | null>(null);
  /** How many match the search and the dates; the list holds 200 of them at most. */
  const [found, setFound] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  const listRequest = useRef(0);
  const [statusFilter, setStatusFilter] = useState("");
  const [sort, setSort] = useState<"created_desc" | "created_asc">("created_desc");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState("");

  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [loadedDetail, setDetail] = useState<DraftDetail | null>(null);
  // Only the chosen product's: while another one is read, or could not be, nothing of the one before
  // may be edited or saved under the new choice.
  const detail = loadedDetail?.product.id === selectedProductId ? loadedDetail : null;
  const selectedNow = useRef<string | null>(null);
  selectedNow.current = selectedProductId;
  const detailRequest = useRef(0);
  const [detailFailed, setDetailFailed] = useState(false);
  const [inventory, setInventory] = useState<InventoryBreakdown | null>(null);
  const [preflight, setPreflight] = useState<PreflightCheck | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  /** What stopped adding photos part way. */
  const [photoStop, setPhotoStop] = useState<PhotoStop | null>(null);

  const [itemSpecifics, setItemSpecifics] = useState<Record<string, string | null>>({});
  const [condition, setCondition] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [initialPriceInput, setInitialPriceInput] = useState("");
  const [profitPreview, setProfitPreview] = useState<ProfitPreviewData | null>(null);
  const [seoKeywords, setSeoKeywords] = useState<string[]>([]);
  const [internalNotes, setInternalNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);

  /** Whether the open draft holds something typed and not saved (read by the list, which loads on its own). */
  const unsaved = useRef(false);

  const loadDrafts = useCallback(async () => {
    const request = ++listRequest.current;
    setListLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set("status", statusFilter);
      params.set("sort", sort);
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      if (query.trim()) params.set("q", query.trim());
      const res = await apiGet<{ drafts: DraftListItem[]; total: number; kpi: DraftsKpi }>(`/admin/drafts?${params.toString()}`);
      if (request !== listRequest.current) return;
      setDrafts(res.drafts);
      setFound(res.total);
      setListFailed(false);
      setKpi(res.kpi);
      setSelectedProductId((current) => {
        // Something typed and not saved: narrowing the list does not close it.
        if (current && (unsaved.current || res.drafts.some((d) => d.productId === current))) return current;
        // A phone shows the list first; nothing is opened (or loaded) before a tap.
        return window.matchMedia(PHONE_QUERY).matches ? null : (res.drafts[0]?.productId ?? null);
      });
    } catch (err) {
      if (request !== listRequest.current) return;
      setListFailed(true);
      notify(`下書き一覧を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      if (request === listRequest.current) setListLoading(false);
    }
  }, [statusFilter, sort, from, to, query, notify]);

  useEffect(() => {
    if (ready) void loadDrafts();
  }, [ready, loadDrafts]);

  // The open product follows the address: the phone's back button returns to the list.
  useEffect(() => {
    const follow = () => {
      const next = openReviewFromSearch(window.location.search);
      setOpen(next);
      if (next?.kind === "draft") setSelectedProductId(next.productId);
    };
    follow();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);

  // A product opens at its top; the list comes back where it was left.
  const openKey = open ? `${open.kind}:${open.productId}` : null;
  useEffect(() => {
    if (isPhone) window.scrollTo(0, openKey ? 0 : listScroll.current);
  }, [isPhone, openKey]);

  /** Before the open draft's fields are replaced by another product's. */
  function leave(go: () => void) {
    if (!dirty || window.confirm("保存していない変更があります。このまま別の商品に移ると消えます。よろしいですか？")) go();
  }

  function selectDraft(productId: string) {
    if (productId !== selectedProductId) leave(() => setSelectedProductId(productId));
  }

  function openReview(next: OpenReview) {
    if (next.kind === "draft" && next.productId !== selectedProductId) leave(() => showReview(next));
    else showReview(next);
  }

  function showReview(next: OpenReview) {
    listScroll.current = window.scrollY;
    window.history.pushState(null, "", openReviewSearch(next));
    setOpen(next);
    if (next.kind === "draft") setSelectedProductId(next.productId);
  }

  /** From one product to another without the list between: "back" still returns to the list. */
  function moveTo(next: OpenReview) {
    window.history.replaceState(null, "", openReviewSearch(next));
    setOpen(next);
    if (next.kind === "draft") setSelectedProductId(next.productId);
  }

  function backToList() {
    window.history.replaceState(null, "", window.location.pathname);
    setOpen(null);
  }

  const loadDetail = useCallback(
    async (productId: string) => {
      // Asked again after a save, when another product was chosen meanwhile: that one stays.
      if (productId !== selectedNow.current) return;
      const request = ++detailRequest.current;
      setDetailLoading(true);
      setDetailFailed(false);
      try {
        const [d, inv, pre, profit, history] = await Promise.all([
          apiGet<{ product: ProductDetailRow; listings: ChannelListingRow[]; draft: AiListingDraftRow | null; otherProductNames?: string[]; scheduledPublish?: ScheduledPublish | null }>(
            `/admin/products/${productId}`,
          ),
          apiGet<InventoryBreakdown | null>(`/admin/products/${productId}/inventory-breakdown`).catch(() => null),
          apiGet<PreflightCheck>(`/admin/products/${productId}/preflight-check`).catch(() => null),
          apiGet<ProfitPreviewData>(`/admin/products/${productId}/profit-preview`).catch(() => null),
          apiGet<{ auditLog: AuditLogEntry[] }>(`/admin/audit-log?product=${productId}&limit=10`).then((r) => r.auditLog).catch(() => null),
        ]);
        // A slower answer about the product before must not replace the one chosen since.
        if (request !== detailRequest.current) return;
        if (!d.draft) {
          setDetail(null);
          return;
        }
        setDetail({ product: d.product, listings: d.listings, draft: d.draft, otherProductNames: d.otherProductNames, scheduledPublish: d.scheduledPublish, history });
        setItemSpecifics(d.draft.itemSpecifics);
        setCondition(d.draft.condition);
        // The price eBay gets unless the seller saved one: the price settings' target (fees,
        // shipping and profit included) -- the same one publishing uses. The AI's own figure is
        // only yen turned into dollars, so it is shown only when there are no price settings.
        const startPrice = initialPrice(d.draft, profit);
        setPriceInput(startPrice);
        setInitialPriceInput(startPrice);
        setProfitPreview(profit);
        setSeoKeywords(d.draft.seoKeywords);
        setInternalNotes(d.draft.internalNotes ?? "");
        setInventory(inv);
        setPreflight(pre);
      } catch (err) {
        if (request !== detailRequest.current) return;
        setDetailFailed(true);
        notify(`下書きを読み込めませんでした: ${apiErrorText(err)}`);
      } finally {
        if (request === detailRequest.current) setDetailLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!selectedProductId) {
      detailRequest.current++; // an answer still under way belongs to nothing now
      setDetail(null);
      setDetailLoading(false);
      setDetailFailed(false);
      return;
    }
    void loadDetail(selectedProductId);
  }, [selectedProductId, loadDetail]);

  const dirty = useMemo(() => {
    if (!detail) return false;
    const specDirty = JSON.stringify(itemSpecifics) !== JSON.stringify(detail.draft.itemSpecifics);
    const conditionDirty = condition !== detail.draft.condition;
    const priceDirty = priceInput !== initialPriceInput;
    const seoDirty = JSON.stringify(seoKeywords) !== JSON.stringify(detail.draft.seoKeywords);
    const notesDirty = internalNotes !== (detail.draft.internalNotes ?? "");
    return specDirty || conditionDirty || priceDirty || seoDirty || notesDirty;
  }, [detail, itemSpecifics, condition, priceInput, initialPriceInput, seoKeywords, internalNotes]);

  unsaved.current = dirty;
  useUnsavedGuard(dirty);

  /** Null when saving failed; otherwise the corrected values the English text still names. */
  async function saveEdits(): Promise<string[] | null> {
    if (!detail || !selectedProductId) return null;
    const stop = draftPriceStop(priceInput, initialPriceInput);
    if (stop) {
      notify(`${stop}まだ保存していません。`);
      return null;
    }
    setSaving(true);
    try {
      // One after another: the item specifics and the condition both correct lines of the English.
      let stillInText: string[] = [];
      if (JSON.stringify(itemSpecifics) !== JSON.stringify(detail.draft.itemSpecifics)) {
        const saved = await apiPost<{ stillInText?: string[] }>(`/admin/products/${selectedProductId}/draft-item-specifics`, { itemSpecifics });
        stillInText = saved.stillInText ?? [];
      }
      if (condition !== detail.draft.condition) {
        await apiPost(`/admin/products/${selectedProductId}/draft-condition`, { condition });
      }
      const typed = typedDollars(priceInput);
      if (priceInput !== initialPriceInput && typed.kind === "ok") {
        await apiPost(`/admin/products/${selectedProductId}/draft-price`, { suggestedPriceUsd: typed.usdCents / 100 });
      }
      if (JSON.stringify(seoKeywords) !== JSON.stringify(detail.draft.seoKeywords)) {
        await apiPost(`/admin/products/${selectedProductId}/draft-seo-keywords`, { seoKeywords });
      }
      if (internalNotes !== (detail.draft.internalNotes ?? "")) {
        await apiPost(`/admin/products/${selectedProductId}/draft-notes`, { internalNotes: internalNotes || null });
      }
      return stillInText;
    } catch (err) {
      notify(`保存に失敗しました: ${apiErrorText(err)}`);
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    if (!selectedProductId) return;
    const left = await saveEdits();
    if (!left) return;
    notify(left.length > 0 ? `保存しました。${stillInTextJa(left)}` : "保存しました。");
    void loadDetail(selectedProductId);
    void loadDrafts();
  }

  async function handleApprove(publishAt: string | null) {
    if (!selectedProductId) return;
    const stop = draftPriceStop(priceInput, initialPriceInput);
    if (stop) {
      notify(`${stop}まだ出品していません。`);
      return;
    }
    setApproving(true);
    try {
      // What is on the screen is what goes to eBay: unsaved edits are saved first.
      const edited = dirty;
      const left = edited ? await saveEdits() : [];
      if (!left) return;
      if (left.length > 0) {
        void loadDetail(selectedProductId);
        notify(`保存しましたが、まだ出品していません。${stillInTextJa(left)}よければ、もう一度承認してください。`);
        return;
      }
      // eBay's own requirements, for what was just saved. Unanswered blocks nothing: publishing
      // checks them again.
      const check = await apiGet<PreflightCheck>(`/admin/products/${selectedProductId}/preflight-check`).catch(() => null);
      if (check && (check.missingAspects.length > 0 || (check.condition && check.condition.status !== "ok"))) {
        if (selectedNow.current === selectedProductId) setPreflight(check);
        if (edited) void loadDetail(selectedProductId);
        notify(
          check.missingAspects.length > 0
            ? `まだ出品できません。eBayの必須項目を入力してください: ${check.missingAspects.map(aspectWord).join("、")}`
            : "まだ出品できません。商品の状態を選び直してください。",
        );
        return;
      }
      await apiPost(`/admin/products/${selectedProductId}/approve-ebay-listing`, { ...(publishAt ? { publishAt } : {}), ...(detail ? { draftId: detail.draft.id } : {}) });
      // On a phone the next product follows at once; the last one ends at the list.
      const stayed = selectedNow.current === selectedProductId; // not when another product was opened meanwhile
      const next = open && stayed ? neighbours(reviewRows(drafts, holds.holds), open).next : null;
      const done = publishAt ? `${japanTimeText(publishAt)} に eBay に出す予約をしました。` : "eBayへの出品を承認しました。";
      notify(next ? `${done}次の商品を表示します。` : done, "success");
      if (stayed) {
        setSelectedProductId(null);
        if (next) moveTo(next);
        else if (open) backToList();
      }
      void loadDrafts();
    } catch (err) {
      notify(isDraftChanged(err) ? apiErrorText(err) : `承認に失敗しました: ${apiErrorText(err)}`);
      if (isDraftChanged(err)) void loadDetail(selectedProductId);
    } finally {
      setApproving(false);
    }
  }

  const ebayListing = detail?.listings.find((l) => l.channel === "ebay");
  // フィルタ中は0件でも一覧を出す（フィルタを戻せるように）。
  const showDraftTools = drafts.length > 0 || Boolean(statusFilter || query || from || to);

  const editor = (phoneParts?: ReactNode) =>
    detail && (
      <DraftEditorPanel
        product={detail.product}
        draft={detail.draft}
        preflight={preflight}
        refusal={lastEbayRefusal(detail.listings)}
        otherProductNames={detail.otherProductNames}
        onBase={detail.listings.some((l) => l.channel === "base")}
        photoAdd={
          <ProductPhotoAdd
            productId={detail.product.id}
            stop={photoStop?.productId === detail.product.id ? photoStop : null}
            images={detail.product.images}
            place={photoEditPlace(detail.product, detail.listings.some((l) => l.channel === "base" && l.status === "published" && Boolean(l.externalId)))}
            ebayPublished={detail.listings.some((l) => l.channel === "ebay" && l.status === "published" && Boolean(l.externalId))}
            onEnd={({ added, message, stop, images }) => {
              const { id } = detail.product;
              setPhotoStop(stop);
              if (message) notify(message, "success");
              // Only the photos: what the seller typed here and has not saved stays.
              setDetail((d) => (d?.product.id === id ? { ...d, product: { ...d.product, images } } : d));
              if (added > 0) void loadDrafts();
            }}
          />
        }
        itemSpecifics={itemSpecifics}
        onItemSpecificChange={(key, value) => setItemSpecifics((s) => ({ ...s, [key]: value }))}
        condition={condition}
        onConditionChange={setCondition}
        priceInput={priceInput}
        priceBefore={initialPriceInput}
        onPriceChange={setPriceInput}
        profitPreview={profitPreview}
        onSave={handleSave}
        onApprove={handleApprove}
        scheduled={detail.scheduledPublish}
        onScheduleCanceled={() => {
          notify("予約を取り消しました。eBay には出ません。", "success");
          void loadDrafts();
          if (selectedProductId) void loadDetail(selectedProductId);
        }}
        saving={saving}
        approving={approving}
        dirty={dirty}
        key={detail.product.id}
        phone={phoneParts !== undefined}
        onRedrafted={() => {
          void loadDrafts();
          if (selectedProductId) void loadDetail(selectedProductId);
        }}
      >
        {phoneParts}
      </DraftEditorPanel>
    );

  // While what is typed is no price, the saved one is still what goes to eBay.
  const typedPrice = typedDollars(priceInput);
  const shownPrice = typedPrice.kind === "ok" ? typedPrice : typedDollars(initialPriceInput);
  const comparison = detail && (
    <DraftComparisonPanel
      product={detail.product}
      draft={detail.draft}
      ebayListing={ebayListing}
      priceTyped={typedPrice.kind === "ok" && priceInput !== initialPriceInput}
      ebayPriceUsdCents={shownPrice.kind === "ok" && (profitPreview?.ok || detail.draft.priceSetBy === "merchant") ? shownPrice.usdCents : null}
    />
  );
  const history = detail && <DraftHistoryPanel entries={detail.history} />;
  const keywords = <SeoKeywordsEditor keywords={seoKeywords} onChange={setSeoKeywords} />;
  const notes = (
    <textarea
      className="draft-notes-textarea"
      value={internalNotes}
      onChange={(e) => setInternalNotes(e.target.value)}
      placeholder="自分用のメモ（買い手には見えません）"
      rows={4}
    />
  );
  const filters = (
    <div className="drafts-list-filters">
      <input type="text" placeholder="商品名・商品番号で検索" aria-label="商品名・商品番号で検索" value={query} onChange={(e) => setQuery(e.target.value)} />
      <Select label="状態" value={statusFilter} onChange={setStatusFilter}>
        <option value="">すべて</option>
        <option value="needs_review">要確認のみ</option>
      </Select>
      <Select label="並び替え" value={sort} onChange={(v) => setSort(v as "created_desc" | "created_asc")}>
        <option value="created_desc">作成日(新しい順)</option>
        <option value="created_asc">作成日(古い順)</option>
      </Select>
    </div>
  );

  const someFailed = listFailed || holds.failed;
  const reloadFailed = () => {
    if (listFailed) void loadDrafts();
    if (holds.failed) void holds.load();
  };

  const notListed = listFailed ? 0 : Math.max(0, found - drafts.length);
  const notListedNote = notListed > 0 && <p className="inventory-detail-hint">ここに出るのは{drafts.length}件までです。ほかの{notListed.toLocaleString("ja-JP")}件は、商品名か商品番号で検索すると出てきます。</p>;

  if (isPhone && ready && kpi) {
    // The rows of a list that could not be read again are the ones of an earlier search.
    const rows = reviewRows(listFailed ? [] : drafts, holds.holds);
    const openHold = open?.kind === "hold" ? holds.holds.find((h) => h.productId === open.productId) : undefined;
    const openDraft = open?.kind === "draft" && detail?.product.id === open.productId && !detailLoading;
    const around = open ? neighbours(rows, open) : null;
    const loadingOpen = open?.kind === "hold" ? !holds.loaded : detailLoading || listLoading;
    return (
      <>
        <Topbar />
        <div className="page page-wide">
          {open ? (
            <>
              <div className="review-nav">
                <button type="button" className="review-back" onClick={backToList}>
                  ← 一覧に戻る
                </button>
                {around && around.position > 0 && rows.length > 1 && (
                  <div className="review-nav-move">
                    <button type="button" className="secondary" aria-label="前の商品" disabled={!around.previous} onClick={() => around.previous && leave(() => moveTo(around.previous!))}>
                      前へ
                    </button>
                    <span>
                      {around.position} / {rows.length}
                    </span>
                    <button type="button" className="secondary" aria-label="次の商品" disabled={!around.next} onClick={() => around.next && leave(() => moveTo(around.next!))}>
                      次へ
                    </button>
                  </div>
                )}
              </div>
              {openHold ? (
                <HoldDetail hold={openHold} state={holds} />
              ) : openDraft ? (
                editor(
                  <>
                    <Fold title="BASE の商品情報と見くらべる">{comparison}</Fold>
                    <Fold title="検索キーワード・メモ・履歴">
                      {keywords}
                      {notes}
                      {history}
                    </Fold>
                  </>,
                )
              ) : (
                <Card>
                  {loadingOpen ? (
                    <SkeletonRows count={3} />
                  ) : open.kind === "draft" && detailFailed ? (
                    <LoadFailed onRetry={() => void loadDetail(open.productId)} />
                  ) : open.kind === "hold" && holds.failed ? (
                    <LoadFailed onRetry={() => void holds.load()} />
                  ) : (
                    <EmptyState>この商品は、もう確認待ちではありません。</EmptyState>
                  )}
                </Card>
              )}
            </>
          ) : (
            <>
              <PageHeader title={someFailed ? "確認待ち" : `確認待ち（${rows.length + notListed}件）`} lead="商品をタップすると、内容を見て承認や入力ができます。" />
              <HoldsEstimateCallout state={holds} />
              {someFailed && (
                <Card>
                  <LoadFailed what="確認待ちの商品の一部を" onRetry={reloadFailed} />
                </Card>
              )}
              {rows.length > 0 ? (
                <>
                  <PhoneReviewList rows={rows} onOpen={openReview} />
                  {notListedNote}
                </>
              ) : (
                !someFailed && <Card>{listLoading || !holds.loaded ? <SkeletonRows count={3} /> : <EmptyState>いま確認が必要な商品はありません。</EmptyState>}</Card>
              )}
              {showDraftTools && <Fold title="検索・並び替え">{filters}</Fold>}
            </>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <Topbar />
      <div className="page page-wide">
        <PageHeader
          title="確認待ち"
          lead="eBayに出す前や変更を送る前に、あなたの確認や入力が必要な商品です。入力すると自動でもう一度判定します。"
        />

        {!ready || (listLoading && !kpi) ? (
          <SkeletonRows count={4} />
        ) : !kpi ? (
          <Card>
            <LoadFailed onRetry={() => void Promise.all([loadDrafts(), holds.load()])} />
          </Card>
        ) : (
          kpi && (
            <>
              {holds.failed && (
                <Card>
                  <LoadFailed what="情報が足りない商品を" onRetry={() => void holds.load()} />
                </Card>
              )}
              <ListingHoldsPanel state={holds} />

              <div className="drafts-section-head">
                <div>
                  <h2 className="drafts-section-title">出品する前の確認（{kpi.reviewPending}件）</h2>
                  <p className="drafts-section-lead">
                    自動で作った英語の出品文です。「承認して出品」を押すまで eBay には出ません。
                    {kpi.publishedToday > 0 ? `今日は${kpi.publishedToday}件をeBayに出品しました。` : ""}
                  </p>
                </div>
                {showDraftTools && (
                  <div className="draft-date-range">
                    <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="開始日" />
                    <span>〜</span>
                    <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="終了日" />
                  </div>
                )}
              </div>

              {!showDraftTools ? (
                <Card>
                  <EmptyState>いま確認が必要な出品文はありません。</EmptyState>
                </Card>
              ) : (
              <div className="drafts-layout">
                <Card className="drafts-list-card">
                  {filters}
                  {listFailed ? (
                    <LoadFailed onRetry={() => void loadDrafts()} />
                  ) : (
                    <>
                      <div className="drafts-list-count">商品（{drafts.length + notListed}件）</div>
                      {notListedNote}
                      <DraftListPanel drafts={drafts} selectedProductId={selectedProductId} onSelect={selectDraft} />
                    </>
                  )}
                </Card>

                <div className="drafts-main-col">
                  {detailLoading || !detail ? (
                    <Card>
                      {detailLoading ? (
                        <SkeletonRows count={3} />
                      ) : detailFailed && selectedProductId ? (
                        <LoadFailed onRetry={() => void loadDetail(selectedProductId)} />
                      ) : (
                        <EmptyState>左の一覧から商品を選んでください。</EmptyState>
                      )}
                    </Card>
                  ) : (
                    editor()
                  )}
                </div>

                <div className="drafts-side-col">
                  {detail && (
                    <>
                      <Card>
                        <div className="section-eyebrow">BASE の商品情報と見くらべる</div>
                        {comparison}
                      </Card>
                      <Card>
                        <div className="section-eyebrow">履歴</div>
                        {history}
                      </Card>
                      <Card>
                        <div className="section-eyebrow">検索キーワード</div>
                        {keywords}
                      </Card>
                      <Card>
                        <div className="section-eyebrow">自分用のメモ（買い手には見えません）</div>
                        {notes}
                      </Card>
                    </>
                  )}
                  {detail && inventory && (
                    <Card>
                      <div className="section-eyebrow">在庫</div>
                      <p style={{ fontSize: "0.85rem" }}>
                        手元に {inventory.onHand}点 ・ 売れるのは {inventory.available}点
                      </p>
                    </Card>
                  )}
                </div>
              </div>
              )}
            </>
          )
        )}
      </div>
    </>
  );
}
