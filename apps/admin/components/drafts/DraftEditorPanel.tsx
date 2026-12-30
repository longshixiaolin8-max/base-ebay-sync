import { EBAY_ITEM_CONDITIONS, ebayConditionLabel } from "@/lib/ai-draft-copy";
import { sanitizeDraftHtml } from "@/lib/sanitize-html";
import type { AiListingDraftRow, PreflightCheck, ProductDetailRow, ScheduledPublish } from "./types";
import { Badge } from "@/components/ui/Badge";
import { draftPrice } from "./draft-price";
import { priceFollowedNote } from "./price-to-send";
import { TakeHomeLine, type ProfitPreviewData } from "./ProfitPreview";
import { MarketPrices } from "@/components/products/MarketPrices";
import { FIELD_LABEL_JA } from "@/lib/ai-draft-copy";
import { aspectLabel, aspectWord } from "@/lib/aspect-label";
import { LastRefusal, OtherProduct } from "@/components/products/DraftChecks";
import { Fold } from "./Fold";
import { ListingCheck } from "./ListingCheck";
import { DutyWordingCheck } from "@/components/templates/DutyWordingNote";
import { MakeEnglishDraft } from "@/components/products/MakeEnglishDraft";
import { guessedAspects, guessWords } from "./guessed-aspects";
import { PhotoStrip } from "./PhotoStrip";
import { PublishWhen, ReservedPublish } from "./PublishWhen";
import { japanInputToIso, japanTimeText, scheduleProblem } from "@/lib/publish-schedule";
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
  /** The price the box opened with. */
  priceBefore: string;
  onPriceChange: (value: string) => void;
  profitPreview: ProfitPreviewData | null;
  onSave: () => void;
  /** With a time (an instant), approved for then; null = now. */
  onApprove: (publishAt: string | null) => void;
  scheduled?: ScheduledPublish | null;
  onScheduleCanceled?: () => void;
  saving: boolean;
  approving: boolean;
  dirty: boolean;
  /** Why the last approval did not reach eBay. */
  refusal?: string | null;
  /** What the description names, when it seems to be about another product than the title. */
  otherProductNames?: string[];
  /** Photos can be added to it (see ProductPhotoAdd), and the button that does. */
  onBase?: boolean;
  photoAdd?: ReactNode;
  /** One product on a phone screen: the long parts are folded. */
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
  priceBefore,
  onPriceChange,
  profitPreview,
  onSave,
  onApprove,
  scheduled = null,
  onScheduleCanceled,
  saving,
  approving,
  dirty,
  refusal = null,
  otherProductNames,
  onBase = false,
  photoAdd,
  phone = false,
  onRedrafted,
  children,
}: DraftEditorPanelProps) {
  const [confirming, setConfirming] = useState(false);
  const [when, setWhen] = useState<string | null>(null);
  const [whenProblem, setWhenProblem] = useState<string | null>(null);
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
  const description = (
    <>
      <div className="ai-description-preview" dangerouslySetInnerHTML={{ __html: sanitizeDraftHtml(draft.descriptionHtmlEn) }} />
      {phone && englishEditLink}
    </>
  );
  const category = (
    <>
      {draft.categoryCandidates.length === 0 ? (
        <p className="draft-editor-readonly-note">カテゴリがまだ決まっていません。</p>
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
        カテゴリは、ここでは変えられません。「使用中」のカテゴリで出します。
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
  /** The price the settings give (fees, shipping and profit in it), to go back to after trying another. */
  const target = profitPreview?.ok ? (profitPreview.targetUsdCents / 100).toFixed(2) : null;
  const followed = priceFollowedNote(draft, product.priceJpy, profitPreview);
  const typedPrice = draftPrice(priceInput, priceBefore, profitPreview);
  const typedCents = typedPrice.kind === "ok" ? typedPrice.usdCents : null;
  /** A price under the lowest profit is raised to it when sent. */
  const sentCents = typedCents !== null && profitPreview?.ok ? Math.max(typedCents, profitPreview.floorUsdCents) : typedCents;
  const priceCaution = typedPrice.kind === "ok" ? typedPrice.caution : null;
  const price = (
    <>
      <label className="draft-price-field">
        <span>eBay で売る値段（ドル）</span>
        {/* Not a number-type box: scrolling over it changes the price, and "1,5" is read as 15. */}
        <input type="text" inputMode="decimal" value={priceInput} onChange={(e) => onPriceChange(e.target.value)} />
      </label>
      {followed && typedCents === draft.suggestedPriceUsd && <p className="inventory-detail-hint">{followed}</p>}
      {typedPrice.kind === "problem" ? (
        <p className="auth-error" role="alert">{typedPrice.text}</p>
      ) : (
        <TakeHomeLine preview={profitPreview} priceInput={typedPrice.kind === "ok" ? typedPrice.plain : ""} />
      )}
      {priceCaution && <p className="auth-error" role="status">{priceCaution}</p>}
      {profitPreview?.ok && target !== null && typedCents !== profitPreview.targetUsdCents && (
        <button type="button" className="secondary" onClick={() => onPriceChange(target)}>
          おすすめの価格に戻す（${target}）
        </button>
      )}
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

  const part = (heading: string, body: ReactNode, open = false) =>
    phone ? (
      <Fold title={heading} open={open}>
        {body}
      </Fold>
    ) : (
      <section className="card card-pad">
        <div className="section-eyebrow">{heading}</div>
        {body}
      </section>
    );

  return (
    <div className="draft-editor-panel">
      {phone && <PhotoStrip images={product.images} title={product.title} />}
      <div className="draft-editor-header">
        <div className="draft-editor-header-body">
          <h2>{product.title}</h2>
          <div className="draft-editor-meta">
            {phone ? `BASE の価格 ¥${product.priceJpy.toLocaleString()}` : `BASE の価格 ¥${product.priceJpy.toLocaleString()} ・ 商品番号 ${product.sku} ・ 作成 ${new Date(draft.createdAt).toLocaleString("ja-JP")}`}
          </div>
        </div>
      </div>
      {!phone && <PhotoStrip images={product.images} title={product.title} wrap />}
      {photoAdd}

      {(missingAspectsCount > 0 || conditionBlocked || draft.freshness === "price_changed") && (
        <div className="draft-editor-warnings">
          {missingAspectsCount > 0 && <Badge tone="error">入力が必要: {preflight!.missingAspects.map(aspectWord).join("、")}</Badge>}
          {conditionBlocked && <Badge tone="error">商品の状態を選び直してください</Badge>}
          {draft.freshness === "price_changed" && <Badge tone="warn">BASE の値段が変わりました</Badge>}
        </div>
      )}

      {scheduled && <ReservedPublish productId={product.id} reserved={scheduled} onCanceled={() => onScheduleCanceled?.()} />}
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

      {specificsFirst &&
        part(missingAspectsCount > 0 ? "商品の詳細項目（入力してください）" : "商品の詳細項目（確かめてください）", specifics, true)}
      <section className="card card-pad">
        <div className="section-eyebrow">価格</div>
        {price}
      </section>
      <section className="card card-pad">
        <div className="section-eyebrow">商品の状態</div>
        {conditionChoice}
      </section>
      <section className="card card-pad">
        <div className="section-eyebrow">英語のタイトル</div>
        <h3>{draft.titleEn}</h3>
        <p className="draft-editor-readonly-note">買い手が eBay で探すときは、このタイトルと「商品の詳細項目」の言葉が手がかりになります。</p>
        {englishEditLink}
        {unknownFacts.length > 0 && (
          <p className="draft-editor-readonly-note">
            BASE の説明からは分からず、英語の文に書いていないこと: {unknownFacts.join("、")}
          </p>
        )}
      </section>
      {part("英語の説明", description)}
      {!specificsFirst && part("商品の詳細項目", specifics)}
      {part("カテゴリ", category)}
      {!outdated && <DutyWordingCheck descriptionHtml={draft.descriptionHtmlEn} categoryId={preflight?.categoryId ?? null} />}
      {!outdated && (
        <ListingCheck
          photos={product.images.length}
          onBase={onBase}
          title={draft.titleEn}
          itemSpecifics={itemSpecifics}
          required={preflight?.missingAspects ?? []}
          guessed={guesses.map((g) => g.name)}
        />
      )}
      {children}
      {confirming ? (
        <div className={`draft-action-bar${phone ? " review-action-bar" : ""}`}>
          <PublishWhen
            value={when}
            onChange={(v) => {
              setWhen(v);
              setWhenProblem(null);
            }}
          />
          {whenProblem && <p className="auth-error" role="alert">{whenProblem}</p>}
          <p className="review-confirm">
            {when !== null && japanInputToIso(when) ? `${japanTimeText(japanInputToIso(when)!)}（日本時間）に、` : ""}
            {sentCents !== null ? `約$${(sentCents / 100).toFixed(2)} で ` : ""}eBay に出します。よろしいですか？
            {priceCaution && ` ${priceCaution}`}
            {guesses.length > 0 && ` 推測のままの内容: ${guesses.map((g) => `${aspectWord(g.name)} ${guessWords(g)}`).join("、")}`}
          </p>
          <button type="button" className="secondary" onClick={() => setConfirming(false)} disabled={approving}>
            やめる
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              const problem = when === null ? null : scheduleProblem(when, Date.now());
              setWhenProblem(problem);
              if (problem) return;
              setConfirming(false);
              onApprove(when === null ? null : japanInputToIso(when));
            }}
          >
            {when === null ? "出品する" : "予約する"}
          </button>
        </div>
      ) : (
        <div className={`draft-action-bar${phone ? " review-action-bar" : ""}`}>
          <button type="button" className="secondary" onClick={onSave} disabled={!dirty || saving}>
            {saving ? "保存中..." : "保存"}
          </button>
          <button type="button" className="button" onClick={() => setConfirming(true)} disabled={approving || saving || conditionBlocked || outdated}>
            {approving ? "送っています..." : "承認して出品"}
          </button>
        </div>
      )}
    </div>
  );
}
