"use client";

import { useEffect, useState, type MutableRefObject } from "react";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { answerLines, appendAnswers, type PhotoDraft, PHOTO_DRAFT_MAX_PHOTOS, PHOTO_DRAFT_NOTES_MAX } from "@/lib/new-listing";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";

/** Answers typed and not yet in the description; null when there are none. Calling it puts them there: "unclear" when some cannot be written. */
export type PendingAnswers = MutableRefObject<(() => "added" | "unclear") | null>;

/**
 * 写真から下書き on /products/new. The AI is asked only when the seller presses the button, once
 * per set of photos (the answer is kept in the tab). What it writes fills only empty fields;
 * a field the seller typed is replaced only by their own "置き換える". What the photos cannot
 * tell is asked, and the answers are added to the description by plain code.
 */
export function PhotoDraftPanel(props: {
  /** Where to ask for the draft (a listing's or a product's photo-draft); null = not yet. */
  draftUrl: string | null;
  /** The answer is kept in the tab under this key (the photos it was made from). */
  cacheKey: string | null;
  /** Photos the draft is made from; nothing is shown without any. */
  photoCount: number;
  /** The product page says it a little differently (the photos are already listed). */
  variant?: "listing" | "product";
  disabled: boolean;
  titleJa: string;
  descriptionJa: string;
  /** Saves what is on screen, so the server reads the same photos; false = do not ask. */
  beforeDraft: () => Promise<boolean>;
  onFillEmpty: (draft: PhotoDraft) => void;
  onReplace: (field: "titleJa" | "descriptionJa", value: string) => void;
  /** For the page's own button: what is listed or saved must not leave an answer behind. */
  pending: PendingAnswers;
}) {
  const { draftUrl, cacheKey, photoCount } = props;
  const [notes, setNotes] = useState("");
  const [draft, setDraft] = useState<PhotoDraft | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [unclear, setUnclear] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A draft made earlier in this tab for these very photos.
  useEffect(() => {
    if (!cacheKey) return;
    try {
      const kept = sessionStorage.getItem(cacheKey);
      setDraft(kept ? (JSON.parse(kept) as PhotoDraft) : null);
    } catch {
      setDraft(null);
    }
  }, [cacheKey]);

  async function makeDraft() {
    if (!draftUrl || !cacheKey) return;
    setError(null);
    setWorking(true);
    try {
      if (!(await props.beforeDraft())) return;
      const { draft: made } = await apiPost<{ draft: PhotoDraft }>(draftUrl, { notes });
      setDraft(made);
      setAnswers({});
      setUnclear([]);
      try {
        sessionStorage.setItem(cacheKey, JSON.stringify(made));
      } catch {
        // storage full or off: the draft still shows
      }
      props.onFillEmpty(made);
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setWorking(false);
    }
  }

  function startOver() {
    if (cacheKey) {
      try {
        sessionStorage.removeItem(cacheKey);
      } catch {
        // nothing kept
      }
    }
    setDraft(null);
    setError(null);
  }

  function addAnswers(): "added" | "unclear" {
    if (!draft) return "added";
    const given = draft.questions.map((q) => ({ field: q.field, question: q.question, answer: answers[q.field] ?? "" }));
    const next = appendAnswers(props.descriptionJa, given);
    if (next !== props.descriptionJa) props.onReplace("descriptionJa", next);
    // Answers that could not be written stay in their boxes, with a note, for the seller to reword.
    const { unclear: left } = answerLines(given);
    setUnclear(left);
    setAnswers(Object.fromEntries(draft.questions.filter((q) => left.includes(q.question)).map((q) => [q.field, answers[q.field] ?? ""])));
    return left.length > 0 ? "unclear" : "added";
  }

  const answered = photoCount > 0 && (draft?.questions.some((q) => (answers[q.field] ?? "").trim() !== "") ?? false);
  useUnsavedGuard(answered);
  const { pending } = props;
  useEffect(() => {
    pending.current = answered ? addAnswers : null;
    return () => void (pending.current = null);
  });

  if (photoCount === 0) return null;

  return (
    <section className="card card-pad photo-draft" aria-label="写真から下書きを作る">
      <div className="new-listing-section-head">
        <h2>写真から下書きを作る</h2>
        <span className="inventory-detail-hint">任意</span>
      </div>
      {!draft && (
        <>
          <p className="inventory-detail-hint">
            {props.variant === "product"
              ? "この商品の写真と、いま書いてある説明から、商品名と説明の案を AI が作ります。書いてあることは活かし、写真だけで分からないことは質問します。保存するまで商品は変わりません。写真は Google の AI に送られます(ボタンを押したときだけ)。"
              : "写真に写っている文字や見た目から、商品名と説明の案を作ります。状態と価格はご自身で選んでください。写真は Google の AI に送られます(ボタンを押したときだけ)。"}
          </p>
          <label className="photo-draft-notes">
            わかっていること(任意)
            <textarea
              rows={2}
              maxLength={PHOTO_DRAFT_NOTES_MAX}
              value={notes}
              disabled={props.disabled || working}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例: 購入店、サイズ、動作確認済み など"
            />
          </label>
        </>
      )}
      {error && (
        <p className="new-listing-field-error" role="alert">
          {error}
        </p>
      )}
      {!draft ? (
        <button type="button" className="secondary" disabled={props.disabled || working || !draftUrl} onClick={() => void makeDraft()}>
          {working ? "写真を読んでいます…(10〜30秒)" : props.variant === "product" ? "AI に商品名と説明の案を作ってもらう" : "写真から商品名と説明の案を作る"}
        </button>
      ) : (
        <div className="photo-draft-result">
          {photoCount > PHOTO_DRAFT_MAX_PHOTOS && <p className="inventory-detail-hint">最初の{PHOTO_DRAFT_MAX_PHOTOS}枚の写真から作りました。</p>}
          {draft.skippedPhotos > 0 && <p className="inventory-detail-hint">読めなかった写真が{draft.skippedPhotos}枚ありました。</p>}
          <DraftField
            label="商品名の案"
            value={draft.titleJa}
            current={props.titleJa}
            disabled={props.disabled}
            onUse={() => props.onReplace("titleJa", draft.titleJa.trim())}
          />
          <DraftField
            label="説明の案"
            value={draft.descriptionJa}
            current={props.descriptionJa}
            disabled={props.disabled}
            onUse={() => props.onReplace("descriptionJa", draft.descriptionJa.trim())}
          />
          {draft.visibleFlaws.length > 0 && (
            <p className="photo-draft-flaws">写真で見えた傷・汚れ: {draft.visibleFlaws.join("、")}(「商品の状態」を選ぶときの参考に)</p>
          )}
          {draft.questions.length > 0 && (
            <div className="photo-draft-questions">
              <h3>写真だけではわからないこと</h3>
              <p className="inventory-detail-hint">答えると説明の最後に追加します。わからない項目は空欄のままで大丈夫です。刻印の「925」などは「シルバー925(SV925)」と書きます。</p>
              {draft.questions.map((q) => (
                <label key={q.field}>
                  {q.question}
                  <input
                    type="text"
                    value={answers[q.field] ?? ""}
                    disabled={props.disabled}
                    onChange={(e) => setAnswers((a) => ({ ...a, [q.field]: e.target.value }))}
                  />
                </label>
              ))}
              {unclear.length > 0 && (
                <p className="new-listing-field-error" role="alert">
                  「はい」「いいえ」だけでは説明に書けない答えがありました。中身を書いてください(例: 「留め具は問題なく閉まります」):{" "}
                  {unclear.join(" / ")}
                </p>
              )}
              {answered && unclear.length === 0 && <p className="inventory-detail-hint">答えは、まだ説明に入っていません。</p>}
              <button type="button" className="secondary" disabled={props.disabled || !answered} onClick={addAnswers}>
                答えを説明に追加
              </button>
            </div>
          )}
          <button type="button" className="ghost photo-draft-again" disabled={props.disabled} onClick={startOver}>
            わかっていることを足して作り直す(AIの回数を1回使います)
          </button>
        </div>
      )}
    </section>
  );
}

function DraftField(props: { label: string; value: string; current: string; disabled: boolean; onUse: () => void }) {
  const value = props.value.trim();
  if (!value) return null;
  const inUse = props.current.trim() === value;
  return (
    <div className="photo-draft-field">
      <div className="photo-draft-field-head">
        <strong>{props.label}</strong>
        {inUse ? (
          <span className="inventory-detail-hint">入力済み</span>
        ) : (
          <button type="button" className="ghost" disabled={props.disabled} onClick={props.onUse}>
            {props.current.trim() === "" ? "この案を使う" : "この案に置き換える"}
          </button>
        )}
      </div>
      <p className="photo-draft-text">{value}</p>
    </div>
  );
}
