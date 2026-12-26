import { EBAY_ITEM_CONDITIONS, ebayConditionLabel } from "@/lib/ai-draft-copy";
import { sanitizeDraftHtml } from "@/lib/sanitize-html";
import type { AiListingDraftRow, DynamicPrice, PreflightCheck, ProductDetailRow } from "./types";
import { Badge } from "@/components/ui/Badge";
import { ProfitPreview, TakeHomeLine, type ProfitPreviewData } from "./ProfitPreview";
import { MarketPrices } from "@/components/products/MarketPrices";
import { FIELD_LABEL_JA } from "@/lib/ai-draft-copy";
import { aspectLabel, aspectWord } from "@/lib/aspect-label";
import { LastRefusal, OtherProduct } from "@/components/products/DraftChecks";
import { Fold } from "./Fold";
import { MakeEnglishDraft } from "@/components/products/MakeEnglishDraft";
import { guessedAspects, guessWords } from "./guessed-aspects";
import { PhotoStrip } from "./PhotoStrip";
import Link from "next/link";
import { useState, type ReactNode } from "react";

interface DraftEditorPanelProps {
  product: ProductDetailRow;
  draft: AiListingDraftRow;
  preflight: PreflightCheck | null;
  itemSpecifics: Record<string, string | null>;
  onItemSpecificChange: (key: string, value: string) => void;
  condition: string;
  onConditionChange: (value: string) => void;
  priceInput: string;
  onPriceChange: (value: string) => void;
  dynamicPrice: DynamicPrice | null;
  profitPreview: ProfitPreviewData | null;
  onSave: () => void;
  onApprove: () => void;
  saving: boolean;
  approving: boolean;
  dirty: boolean;
  /** Why the last approval did not reach eBay. */
  refusal?: string | null;
  /** What the description names, when it seems to be about another product than the title. */
  otherProductNames?: string[];
  /** One product on a phone screen: price and condition first, the long parts folded. */
  phone?: boolean;
  /** The English was made again from the current text (or needs the seller first). */
  onRedrafted?: () => void;
  /** Phone only: more folded parts, above the buttons. */
  children?: ReactNode;
}

export function DraftEditorPanel({
  product,
  draft,
  preflight,
  itemSpecifics,
  onItemSpecificChange,
  condition,
  onConditionChange,
  priceInput,
  onPriceChange,
  dynamicPrice,
  profitPreview,
  onSave,
  onApprove,
  saving,
  approving,
  dirty,
  refusal = null,
  otherProductNames,
  phone = false,
  onRedrafted,
  children,
}: DraftEditorPanelProps) {
  const [confirming, setConfirming] = useState(false);
  const priceNum = Number(priceInput);
  const referenceJpy = Number.isFinite(priceNum) && dynamicPrice ? Math.round(priceNum / dynamicPrice.fxRateUsdPerJpy) : null;
  const outdated = draft.freshness === "stale";
  const missingAspectsCount = preflight?.missingAspects.length ?? 0;
  // About the saved condition: once another is picked, saving checks that one.
  const conditionCheck = condition === draft.condition ? preflight?.condition : null;
  const conditionBlocked = conditionCheck != null && conditionCheck.status !== "ok";
  const allowed = preflight?.condition?.status === "not_allowed" ? preflight.condition.allowed : null;
  const conditionOptions = [...new Set([condition, ...(allowed ?? EBAY_ITEM_CONDITIONS)])];

  // A required one the draft never named has no entry yet: it still needs a place to be typed.
  const specificKeys = [...new Set([...(preflight?.missingAspects ?? []), ...Object.keys(itemSpecifics)])];
  const guesses = guessedAspects(draft.reviewNotes, itemSpecifics);
  const specificsFirst = missingAspectsCount > 0 || guesses.length > 0;
  const englishEditLink = (
    <p className="draft-editor-readonly-note">
      英語のタイトルと説明は、
      <Link
        href={`/products/detail/?id=${product.id}`}
        onClick={(e) => {
          if (dirty && !window.confirm("保存していない変更があります。このまま移ると消えます。よろしいですか？")) e.preventDefault();
        }}
      >
        商品のページの「商品を編集」
      </Link>
      で直せます。
    </p>
  );
  const title = (
    <>
      <h3>{draft.titleEn}</h3>
      {englishEditLink}
    </>
  );
  const description = (
    <>
      <div className="ai-description-preview" dangerouslySetInnerHTML={{ __html: sanitizeDraftHtml(draft.descriptionHtmlEn) }} />
      {phone && englishEditLink}
    </>
  );
  const category = (
    <>
      {draft.categoryCandidates.length === 0 ? (
        <p className="draft-editor-readonly-note">カテゴリ候補がありません。</p>
      ) : (
        <ul className="draft-category-list">
          {draft.categoryCandidates.map((c, i) => (
            <li key={c.ebayCategoryId}>
              {c.label}
              <span className="inventory-detail-hint"> (番号 {c.ebayCategoryId})</span>
              {i === 0 && <Badge tone="info">使用中</Badge>}
            </li>
          ))}
        </ul>
      )}
      <p className="draft-editor-readonly-note">
        カテゴリの切り替えには現在対応していません。最初の候補が常に使用されます。
      </p>
    </>
  );
  const specifics = (
    <>
      <div className="specifics-grid">
        {specificKeys.map((key) => (
          <label key={key} className="specifics-field">
            <span>{aspectLabel(key)}</span>
            <input
              type="text"
              value={itemSpecifics[key] ?? ""}
              placeholder="未入力"
              onChange={(e) => onItemSpecificChange(key, e.target.value)}
            />
          </label>
        ))}
      </div>
    </>
  );
  const price = (
    <>
      <div className="draft-price-row">
        <label className="draft-price-field">
          <span>eBay販売価格(USD)</span>
          <input type="number" step="0.01" min="0" value={priceInput} onChange={(e) => onPriceChange(e.target.value)} />
        </label>
        <div className="draft-price-reference">
          <span>参考価格(JPY)</span>
          <strong>{referenceJpy != null ? `¥${referenceJpy.toLocaleString()}` : "—"}</strong>
        </div>
        {dynamicPrice && (
          <button type="button" className="secondary" onClick={() => onPriceChange(dynamicPrice.recommendedPriceUsd.toFixed(2))}>
            AI提案価格(${dynamicPrice.recommendedPriceUsd.toFixed(2)})を使用
          </button>
        )}
      </div>
      <ProfitPreview preview={profitPreview} priceInput={priceInput} />
      <MarketPrices productId={product.id} />
    </>
  );
  const phonePrice = (
    <>
      <label className="draft-price-field">
        <span>eBay で売る値段（ドル）</span>
        <input type="number" inputMode="decimal" step="0.01" min="0" value={priceInput} onChange={(e) => onPriceChange(e.target.value)} />
      </label>
      <TakeHomeLine preview={profitPreview} priceInput={priceInput} />
      <MarketPrices productId={product.id} />
    </>
  );
  // Authenticity is never confirmed by software, so naming it here would say nothing.
  const unknownFacts = Object.entries(draft.confidenceFlags)
    .filter(([field, level]) => field !== "authenticity" && level !== "confirmed")
    .map(([field]) => FIELD_LABEL_JA[field] ?? field);
  const conditionChoice = (
    <>
      {conditionCheck?.status === "not_allowed" && (
        <p className="auth-error" role="alert">
          今の状態は、eBay のこのカテゴリでは使えません。実物にいちばん近いものを下から選んで、「保存」を押してください。
        </p>
      )}
      {conditionCheck?.status === "needs_details" && (
        <p className="auth-error" role="alert">
          このカテゴリ（トレーディングカードなど）では、eBay がカードの状態の細かい項目を必ず求めます。このアプリからはまだ送れないため、出品できません。
        </p>
      )}
      <select aria-label="商品の状態" value={condition} onChange={(e) => onConditionChange(e.target.value)}>
        {conditionOptions.map((c) => (
          <option key={c} value={c}>
            {ebayConditionLabel(c)}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <div className="draft-editor-panel">
      {phone && <PhotoStrip images={product.images} title={product.title} />}
      <div className="draft-editor-header">
        {phone ? null : product.images[0] ? (
          <img src={product.images[0]} alt="" className="draft-editor-thumb" />
        ) : (
          <div className="draft-editor-thumb draft-editor-thumb-empty" aria-hidden="true" />
        )}
        <div className="draft-editor-header-body">
          <h2>{product.title}</h2>
          <div className="draft-editor-meta">
            {phone ? `BASE の価格 ¥${product.priceJpy.toLocaleString()}` : `SKU: ${product.sku} ・ 作成: ${new Date(draft.createdAt).toLocaleString("ja-JP")}`}
          </div>
        </div>
      </div>

      {(missingAspectsCount > 0 || conditionBlocked || draft.freshness === "price_changed" || (!phone && draft.needsHumanReview)) && (
        <div className="draft-editor-warnings">
          {missingAspectsCount > 0 && <Badge tone="error">{phone ? `入力が必要: ${preflight!.missingAspects.map(aspectWord).join("、")}` : `必須項目不足(${missingAspectsCount}件)`}</Badge>}
          {conditionBlocked && <Badge tone="error">商品の状態を選び直してください</Badge>}
          {draft.freshness === "price_changed" && <Badge tone="warn">BASEの価格変更あり(eBay価格は自動で再計算)</Badge>}
          {!phone && draft.needsHumanReview && <Badge tone="warn">要確認</Badge>}
        </div>
      )}

      {outdated && <MakeEnglishDraft productId={product.id} held={false} outdated onReady={() => onRedrafted?.()} />}
      <LastRefusal reason={refusal} />
      <OtherProduct names={otherProductNames} />

      {guesses.length > 0 && (
        <div className="auth-error" role="alert">
          BASE に書いていない内容を、推測や写真から入れています。実物と違うまま出すと、返品や返金につながります。違うものは「商品の詳細項目」で直してください。
          <ul>
            {guesses.map((g) => (
              <li key={g.name}>
                {aspectWord(g.name)}: {guessWords(g)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {phone ? (
        <>
          {specificsFirst && (
            <Fold title={missingAspectsCount > 0 ? "商品の詳細項目（入力してください）" : "商品の詳細項目（確かめてください）"} open>
              {specifics}
            </Fold>
          )}
          <section className="card card-pad">
            <div className="section-eyebrow">価格</div>
            {phonePrice}
          </section>
          <section className="card card-pad">
            <div className="section-eyebrow">商品の状態</div>
            {conditionChoice}
          </section>
          <section className="card card-pad">
            <div className="section-eyebrow">英語のタイトル</div>
            <h3>{draft.titleEn}</h3>
            {englishEditLink}
            {unknownFacts.length > 0 && (
              <p className="draft-editor-readonly-note">
                BASE の説明からは分からず、英語の文に書いていないこと: {unknownFacts.join("、")}
              </p>
            )}
          </section>
          <Fold title="英語の説明">{description}</Fold>
          {!specificsFirst && <Fold title="商品の詳細項目">{specifics}</Fold>}
          <Fold title="カテゴリ">{category}</Fold>
          {children}
        </>
      ) : (
        <>
          <section className="card card-pad">
            <div className="section-eyebrow">eBay タイトル(英語)</div>
            {title}
          </section>
          <section className="card card-pad">
            <div className="section-eyebrow">eBay 商品説明(HTML)</div>
            {description}
          </section>
          <section className="card card-pad">
            <div className="section-eyebrow">カテゴリ候補</div>
            {category}
          </section>
          <section className="card card-pad">
            <div className="section-eyebrow">商品詳細(Item Specifics)</div>
            {specifics}
          </section>
          <section className="card card-pad">
            <div className="section-eyebrow">価格設定</div>
            {price}
          </section>
          <section className="card card-pad">
            <div className="section-eyebrow">商品の状態</div>
            {conditionChoice}
          </section>
          <p className="draft-editor-readonly-note">
            日本語の内容を BASE で直すと、英語の文も新しく作り直します。
          </p>
        </>
      )}
      {phone && confirming ? (
        <div className="draft-action-bar review-action-bar">
          <p className="review-confirm">{priceInput.trim() ? `約$${priceInput} で ` : ""}eBay に出します。よろしいですか？
            {guesses.length > 0 && ` 推測のままの内容: ${guesses.map((g) => `${aspectWord(g.name)} ${guessWords(g)}`).join("、")}`}
          </p>
          <button type="button" className="secondary" onClick={() => setConfirming(false)} disabled={approving}>
            やめる
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              setConfirming(false);
              onApprove();
            }}
          >
            出品する
          </button>
        </div>
      ) : (
        <div className={`draft-action-bar${phone ? " review-action-bar" : ""}`}>
          <button type="button" className="secondary" onClick={onSave} disabled={!dirty || saving}>
            {saving ? "保存中..." : "保存"}
          </button>
          <button type="button" className="button" onClick={phone ? () => setConfirming(true) : onApprove} disabled={approving || saving || conditionBlocked || outdated}>
            {approving ? "公開中..." : "承認して出品"}
          </button>
        </div>
      )}
    </div>
  );
}
