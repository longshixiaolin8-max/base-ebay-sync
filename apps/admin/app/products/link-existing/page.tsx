"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { afterLinking, choicesFor, startingDecisions, stockAfterLinkText, stockPlan, type Decision, type Decisions, type Linkable, type LinkableProduct, type UnmanagedListing } from "@/lib/link-existing";
import { getCurrentUser } from "@/lib/supabase-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { LinkIcon } from "@/components/icons";
import { EbaySiteListings } from "@/components/products/EbaySiteListings";
import { OnboardingStepper } from "@/components/OnboardingStepper";

// "2": what was saved before also held guesses nobody had chosen.
function storageKey(tenantId: string): string {
  return `link-existing-decisions-2:${tenantId}`;
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * 導入前からeBayに出品されていた商品(このプラットフォームがまだ知らない出品)を、
 * BASE側の商品と紐付ける画面。紐付けずに承認・出品を進めると、同じ商品が
 * product-fetch/ai-generate-worker経由で新規に重複出品されうる -- その事故を防ぐための
 * 唯一の導線。候補判定は GET /admin/ebay/unmanaged-listings、最初の選択は lib/link-existing.ts。
 *
 * 決定は1件ずつレビューし、ローカルにのみ保持(タブごとの一時状態+ localStorageへの保存)
 * して、最後にまとめて確認してから実際のAPI呼び出しを行う。eBay側の価格はこのAPIのデータ
 * ソース(Inventory Item)には含まれないため表示しない(在庫アイテムAPIは価格を持たず、
 * 実際の価格は別のOffer APIにあるため、ここで数値を出すと必ず偽の$0になってしまう)。
 */
function LinkExistingListingsInner() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromOnboarding = searchParams.get("onboarding") === "1";
  const exitHref = fromOnboarding ? "/onboarding" : "/products";
  const exitLabel = fromOnboarding ? "BASE・eBayの接続へ戻る" : "商品の一覧へ戻る";
  const [listings, setListings] = useState<UnmanagedListing[] | null>(null);
  const [products, setProducts] = useState<LinkableProduct[]>([]);
  const [decisions, setDecisions] = useState<Decisions>({});
  /** The listing 「別の商品を選ぶ」 is open for, before a product is chosen. */
  const [choosing, setChoosing] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<"review" | "summary" | "done">("review");
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [applying, setApplying] = useState(false);
  /** Of the last 「確定する」: how many were joined, and what the seller still has to see to. Kept on the page: a notice is gone in seconds. */
  const [outcome, setOutcome] = useState<{ joined: number; todo: string[] } | null>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);
  const [tenantId, setTenantId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setLoadFailed(false);
    try {
      const user = await getCurrentUser();
      const tid = user?.tenantId ?? null;
      setTenantId(tid);

      const found = await apiGet<Linkable>("/admin/ebay/unmanaged-listings");
      setListings(found.unmanagedListings);
      setProducts(found.products);

      let saved: Decisions = {};
      if (tid) {
        try {
          saved = (JSON.parse(localStorage.getItem(storageKey(tid)) ?? "{}") as Decisions | null) ?? {};
        } catch {
          // localStorage can throw in some private-browsing modes -- resuming later is a
          // convenience, not a guarantee, so just start fresh in that case.
        }
      }
      setDecisions(startingDecisions(found.unmanagedListings, found.products, saved));
      setChoosing(null);
      setIndex(0);
      setPhase("review");
    } catch (err) {
      setLoadFailed(true);
      notify(`既存出品を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (ready) void load();
  }, [ready]);

  // 「確定する」 is at the foot of the list, and what came of it at the head of the page.
  useEffect(() => {
    if (outcome && !applying) outcomeBox.current?.scrollIntoView();
  }, [outcome, applying]);

  function persist(next: Decisions) {
    setDecisions(next);
    if (!tenantId) return;
    try {
      localStorage.setItem(storageKey(tenantId), JSON.stringify(next));
    } catch {
      // best-effort only -- resuming later is a convenience, not a guarantee
    }
  }

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const current = listings?.[index] ?? null;
  const currentDecision = current ? decisions[current.externalId] : undefined;
  const suggestedProduct = current?.suggestedProductId ? (productById.get(current.suggestedProductId) ?? null) : null;
  const choices = current ? choicesFor(current.externalId, products, decisions) : [];
  const suggestionTaken = suggestedProduct !== null && !choices.some((p) => p.id === suggestedProduct.id);
  const manualProductId = currentDecision?.action === "link" && currentDecision.productId !== suggestedProduct?.id ? currentDecision.productId : "";
  const isManual = manualProductId !== "" || (current !== null && choosing === current.externalId);
  const chosenProduct = currentDecision?.action === "link" ? (productById.get(currentDecision.productId) ?? null) : null;
  const shownProduct = isManual ? chosenProduct : suggestedProduct;

  function decide(decision: Decision | null, manual = false) {
    if (!current) return;
    const next = { ...decisions };
    if (decision) next[current.externalId] = decision;
    else delete next[current.externalId];
    setChoosing(manual ? current.externalId : null);
    persist(next);
  }

  function goNext() {
    if (!listings) return;
    if (index + 1 >= listings.length) {
      setPhase("summary");
    } else {
      setIndex(index + 1);
    }
  }

  function goBack() {
    if (phase === "summary") {
      setPhase("review");
      return;
    }
    if (index === 0) return;
    setIndex(index - 1);
  }

  function saveForLater() {
    // Every decision is already persisted to localStorage as it's made (see persist()
    // above) -- this button's own job is just to actually leave the page, since otherwise
    // it told the user their progress was saved without doing anything else itself.
    notify("進行状況を保存しました。後でこのページに戻ると続きから再開できます。", "success");
    router.push(exitHref);
  }

  async function confirmAll() {
    if (!listings) return;
    setApplying(true);
    setOutcome(null);
    const joined = new Set<string>();
    const todo: string[] = [];
    let firstRefused: string | null = null;
    try {
      for (const listing of listings) {
        const decision = decisions[listing.externalId];
        if (!decision || decision.action !== "link") continue;
        try {
          const done = await apiPost<{ stock?: { status: string; live?: number; expected?: number } }>(`/admin/products/${decision.productId}/link-ebay-listing`, { externalId: listing.externalId });
          joined.add(listing.externalId);
          const text = stockAfterLinkText(listing.title, done?.stock);
          if (text) todo.push(text);
        } catch (err) {
          firstRefused ??= listing.externalId;
          todo.push(`「${listing.title}」をつなげませんでした。${apiErrorText(err)}`);
        }
      }
      setOutcome({ joined: joined.size, todo });

      // What is left is known from the answers above; eBay's list says the same, and may not be readable now.
      const left = afterLinking({ unmanagedListings: listings, products }, decisions, joined);
      const refreshed = await apiGet<Linkable>("/admin/ebay/unmanaged-listings").catch(() => left);
      setListings(refreshed.unmanagedListings);
      setProducts(refreshed.products);
      const stillUnmanaged = new Set(refreshed.unmanagedListings.map((l) => l.externalId));
      const remainingDecisions: Decisions = {};
      for (const [externalId, decision] of Object.entries(decisions)) {
        if (stillUnmanaged.has(externalId)) remainingDecisions[externalId] = decision;
      }
      setDecisions(remainingDecisions);
      if (tenantId) {
        try {
          if (Object.keys(remainingDecisions).length > 0) {
            localStorage.setItem(storageKey(tenantId), JSON.stringify(remainingDecisions));
          } else {
            localStorage.removeItem(storageKey(tenantId));
          }
        } catch {
          // best-effort
        }
      }

      const again = refreshed.unmanagedListings.findIndex((l) => l.externalId === firstRefused);
      setIndex(Math.max(0, again));
      setPhase(again >= 0 ? "review" : "done");
    } finally {
      setApplying(false);
    }
  }

  const decidedCount = listings ? listings.filter((l) => decisions[l.externalId]).length : 0;

  return (
    <>
      <Topbar />
      <div className="page">
        {fromOnboarding && (
          <div style={{ maxWidth: "640px", marginBottom: "1.5rem" }}>
            <OnboardingStepper current={2} />
          </div>
        )}
        <div className="page-header">
          <div>
            <h1>すでにeBayにある商品とつなぐ</h1>
            <p className="page-lead">
              このサービスを使う前から eBay に出していた商品を、BASE の同じ商品とつなぎます。つながないまま出品すると、同じ商品が eBay に二重に出ることがあります。つないだあとは、売れたときの在庫が合うようになります。eBay に書いた英語と写真は、そのまま残ります。
            </p>
          </div>
          <Link href={exitHref} className="button secondary">
            {exitLabel}
          </Link>
        </div>

        {outcome && (
          <div ref={outcomeBox} className="card card-pad link-outcome" role="status">
            {outcome.joined > 0 && <p className="link-outcome-done">✓ {outcome.joined}件をつなぎました。</p>}
            {outcome.todo.length > 0 && (
              <>
                <p className="link-outcome-head">確かめてください</p>
                <ul>
                  {outcome.todo.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
        {!ready || loading ? (
          <SkeletonRows />
        ) : loadFailed ? (
          <div className="table-wrapper">
            <LoadFailed onRetry={() => void load()} />
          </div>
        ) : phase === "done" ? (
          <div className="card card-pad" style={{ textAlign: "center", padding: "2.5rem 1.5rem" }}>
            <p style={{ fontSize: "1.05rem", fontWeight: 700, margin: 0 }}>つなぎ終わりました</p>
            <p style={{ color: "var(--fg-subtle)", marginTop: "0.5rem" }}>
              見つかった商品は、すべて確認しました。{fromOnboarding ? "続けてBASE・eBayの接続を進めてください。" : "「商品」から確認できます。"}
            </p>
            <Link href={exitHref} className="button" style={{ marginTop: "1.25rem", display: "inline-block" }}>
              {exitLabel}
            </Link>
          </div>
        ) : !listings || listings.length === 0 ? (
          <div className="table-wrapper">
            <EmptyState>
              ここでつなげる商品はありませんでした。eBay のサイトで直接出した商品は、まだつなげませんが、下の一覧で確かめられます。
              {fromOnboarding && (
                <>
                  <br />
                  <Link href="/onboarding" className="button" style={{ marginTop: "1rem", display: "inline-block" }}>
                    BASE・eBayの接続へ戻る
                  </Link>
                </>
              )}
            </EmptyState>
          </div>
        ) : phase === "summary" ? (
          <div className="detail-doc">
            <div className="card card-pad">
              <div className="section-eyebrow">確認({decidedCount}/{listings.length}件に決定済み)</div>
              <ul style={{ margin: "0.75rem 0 0", padding: 0, listStyle: "none" }}>
                {listings.map((l) => {
                  const d = decisions[l.externalId];
                  const linkedProduct = d?.action === "link" ? productById.get(d.productId) : null;
                  return (
                    <li
                      key={l.externalId}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "0.75rem",
                        padding: "0.6rem 0",
                        borderBottom: "1px solid var(--border)",
                        fontSize: "0.88rem",
                      }}
                    >
                      <span>{l.title}</span>
                      {!d ? (
                        <span style={{ color: "var(--warn)" }}>未決定</span>
                      ) : d.action === "skip" ? (
                        <span style={{ color: "var(--fg-subtle)" }}>つながない</span>
                      ) : (
                        <span style={{ color: "var(--accent)" }}>
                          → {linkedProduct ? `${linkedProduct.title} (${linkedProduct.sku})` : "選択した商品"}
                          {linkedProduct && <span className="inventory-detail-hint" style={{ display: "block" }}>{stockPlan(l.quantity, linkedProduct.ebayStock)}</span>}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="auth-callout warn" style={{ marginTop: 0 }}>
              <span>「確定する」を押すと、つなぐと決めた商品をまとめてつなぎます。</span>
            </div>

            <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0 }}>
              <button type="button" className="secondary" onClick={goBack} disabled={applying}>
                ← 戻って修正する
              </button>
              <button type="button" onClick={confirmAll} disabled={applying}>
                {applying ? "反映中..." : "確定する"}
              </button>
            </div>
          </div>
        ) : current ? (
          <div className="detail-doc">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <p style={{ margin: 0, color: "var(--fg-subtle)", fontSize: "0.85rem" }}>同じ商品か確認してください。</p>
              <span className="match-progress">
                商品 {index + 1} / {listings.length}
              </span>
            </div>

            <div className="card">
              <div className="match-card">
                {shownProduct?.image ? (
                  <img src={shownProduct.image} alt="" className="match-card-thumb" />
                ) : (
                  <div className="match-card-thumb" />
                )}
                <div style={{ flex: 1 }}>
                  <span className="badge ok">BASE</span>
                  <div className="match-card-title">{shownProduct?.title ?? "下で商品を選んでください"}</div>
                  {shownProduct && <p className="match-card-desc">{stripHtml(shownProduct.descriptionJa).slice(0, 80)}</p>}
                  {shownProduct && (
                    <div className="match-card-meta">
                      <span>商品番号 {shownProduct.sku}</span>
                      <span className="match-card-price">¥{shownProduct.priceJpy.toLocaleString()}</span>
                      {shownProduct.ebayStock !== null && <span>在庫 {shownProduct.ebayStock}個</span>}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="match-connector">
              <span className="match-connector-icon">
                <LinkIcon />
              </span>
              {isManual ? (
                <span className="badge">自分で選ぶ</span>
              ) : suggestedProduct && current.sameNumber ? (
                <span className="badge ok">商品番号が同じです</span>
              ) : suggestedProduct ? (
                <span className="badge">商品名が似ています（写真と説明も確かめてください）</span>
              ) : (
                <span className="badge">似ている商品は見つかりませんでした</span>
              )}
            </div>

            <div className="card">
              <div className="match-card">
                {current.images[0] ? <img src={current.images[0]} alt="" className="match-card-thumb" /> : <div className="match-card-thumb" />}
                <div style={{ flex: 1 }}>
                  <span className="badge">eBay</span>
                  <div className="match-card-title">{current.title}</div>
                  <p className="match-card-desc">{stripHtml(current.descriptionHtml).slice(0, 80)}</p>
                  <div className="match-card-meta">
                    <span>{current.externalId}</span>
                    <span>在庫 {current.quantity}個</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="card card-pad">
              <div className="section-eyebrow">この商品をどうしますか?</div>
              <div className="match-decision" style={{ marginTop: "0.6rem" }}>
                {suggestedProduct && (
                  <label className="match-decision-option">
                    <input
                      type="radio"
                      name={`decision-${current.externalId}`}
                      checked={!isManual && currentDecision?.action === "link"}
                      disabled={suggestionTaken}
                      onChange={() => decide({ action: "link", productId: suggestedProduct.id })}
                    />
                    {suggestionTaken ? "この商品とつなぐ（ほかの出品で選んでいます）" : "この商品とつなぐ"}
                  </label>
                )}
                <label className="match-decision-option">
                  <input
                    type="radio"
                    name={`decision-${current.externalId}`}
                    checked={isManual}
                    onChange={() => decide(null, true)}
                  />
                  {suggestedProduct ? "別の商品を選ぶ" : "商品を選んでつなぐ"}
                </label>
                {isManual && (
                  <select
                    aria-label="つなぐ商品"
                    className="match-decision-select"
                    value={manualProductId}
                    onChange={(e) => decide(e.target.value ? { action: "link", productId: e.target.value } : null, true)}
                  >
                    <option value="">選択してください</option>
                    {choices
                      .filter((p) => p.id !== suggestedProduct?.id)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title} ({p.sku})
                        </option>
                      ))}
                  </select>
                )}
                <label className="match-decision-option">
                  <input
                    type="radio"
                    name={`decision-${current.externalId}`}
                    checked={!isManual && currentDecision?.action === "skip"}
                    onChange={() => decide({ action: "skip" })}
                  />
                  つながない
                </label>
              </div>
            </div>

            <div className="auth-callout warn" style={{ marginTop: 0 }}>
              <span>確認してから確定します。この後、まとめて内容を確認してから反映されます。</span>
            </div>

            <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0 }}>
              <button type="button" className="secondary" onClick={goBack} disabled={index === 0}>
                ← 戻る
              </button>
              <button type="button" onClick={goNext} disabled={!currentDecision}>
                確定して次へ
              </button>
            </div>
            <div style={{ textAlign: "center" }}>
              <button type="button" onClick={saveForLater} style={{ background: "none", border: "none", color: "var(--accent)", fontSize: "0.85rem", cursor: "pointer" }}>
                保存して後で続ける
              </button>
            </div>
          </div>
        ) : null}
        {ready && !loading && !loadFailed && <EbaySiteListings linkableSkus={listings?.map((l) => l.externalId) ?? []} />}
      </div>
    </>
  );
}

export default function LinkExistingListingsPage() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <LinkExistingListingsInner />
    </Suspense>
  );
}
