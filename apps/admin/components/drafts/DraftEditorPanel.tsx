import { EBAY_ITEM_CONDITIONS, ebayConditionLabel } from "@/lib/ai-draft-copy";
import { sanitizeDraftHtml } from "@/lib/sanitize-html";
import type { AiListingDraftRow, DynamicPrice, PreflightCheck, ProductDetailRow } from "./types";
import { Badge } from "@/components/ui/Badge";
import { ProfitPreview, type ProfitPreviewData } from "./ProfitPreview";
import { MarketPrices } from "@/components/products/MarketPrices";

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
}: DraftEditorPanelProps) {
  const priceNum = Number(priceInput);
  const referenceJpy = Number.isFinite(priceNum) && dynamicPrice ? Math.round(priceNum / dynamicPrice.fxRateUsdPerJpy) : null;
  const missingAspectsCount = preflight?.missingAspects.length ?? 0;
  // About the saved condition: once another is picked, saving checks that one.
  const conditionCheck = condition === draft.condition ? preflight?.condition : null;
  const conditionBlocked = conditionCheck != null && conditionCheck.status !== "ok";
  const allowed = preflight?.condition?.status === "not_allowed" ? preflight.condition.allowed : null;
  const conditionOptions = [...new Set([condition, ...(allowed ?? EBAY_ITEM_CONDITIONS)])];

  return (
    <div className="draft-editor-panel">
      <div className="draft-editor-header">
        {product.images[0] ? (
          <img src={product.images[0]} alt="" className="draft-editor-thumb" />
        ) : (
          <div className="draft-editor-thumb draft-editor-thumb-empty" aria-hidden="true" />
        )}
        <div className="draft-editor-header-body">
          <h2>{product.title}</h2>
          <div className="draft-editor-meta">
            SKU: {product.sku} ・ 作成: {new Date(draft.createdAt).toLocaleString("ja-JP")}
          </div>
        </div>
      </div>

      {(missingAspectsCount > 0 || conditionBlocked || draft.freshness !== "current" || draft.needsHumanReview) && (
        <div className="draft-editor-warnings">
          {missingAspectsCount > 0 && <Badge tone="error">必須項目不足({missingAspectsCount}件)</Badge>}
          {conditionBlocked && <Badge tone="error">商品の状態を選び直してください</Badge>}
          {draft.freshness === "stale" && <Badge tone="error">ソース内容不一致</Badge>}
          {draft.freshness === "price_changed" && <Badge tone="warn">BASEの価格変更あり(eBay価格は自動で再計算)</Badge>}
          {draft.needsHumanReview && <Badge tone="warn">要確認</Badge>}
        </div>
      )}

      <section className="card card-pad">
        <div className="section-eyebrow">eBay タイトル(英語)</div>
        <p className="draft-editor-readonly-note">
          タイトル・説明文は現時点では編集できません。内容に誤りがある場合はBASE側の商品情報を修正し、再生成をお待ちください。
        </p>
        <h3>{draft.titleEn}</h3>
      </section>

      <section className="card card-pad">
        <div className="section-eyebrow">eBay 商品説明(HTML)</div>
        <div className="ai-description-preview" dangerouslySetInnerHTML={{ __html: sanitizeDraftHtml(draft.descriptionHtmlEn) }} />
      </section>

      <section className="card card-pad">
        <div className="section-eyebrow">カテゴリ候補</div>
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
      </section>

      <section className="card card-pad">
        <div className="section-eyebrow">商品詳細(Item Specifics)</div>
        <div className="specifics-grid">
          {Object.keys(itemSpecifics).map((key) => (
            <label key={key} className="specifics-field">
              <span>{key}</span>
              <input
                type="text"
                value={itemSpecifics[key] ?? ""}
                placeholder="未入力"
                onChange={(e) => onItemSpecificChange(key, e.target.value)}
              />
            </label>
          ))}
        </div>
      </section>

      <section className="card card-pad">
        <div className="section-eyebrow">価格設定</div>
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
      </section>

      <section className="card card-pad">
        <div className="section-eyebrow">商品の状態</div>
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
      </section>

      <p className="draft-editor-readonly-note">
        差し戻し・AI再生成は現在未提供です。内容を修正する場合はBASE側の商品情報を編集し、保存してください。
      </p>
      <div className="draft-action-bar">
        <button type="button" className="secondary" onClick={onSave} disabled={!dirty || saving}>
          {saving ? "保存中..." : "保存"}
        </button>
        <button type="button" className="button" onClick={onApprove} disabled={approving || conditionBlocked}>
          {approving ? "公開中..." : "承認して出品"}
        </button>
      </div>
    </div>
  );
}
