import { guessedAspects, guessWords } from "@/components/drafts/guessed-aspects";
import { FIELD_LABEL_JA } from "@/lib/ai-draft-copy";
import { aspectWord } from "@/lib/aspect-label";
import { splitEbayLinks } from "@/lib/ebay-refusal-copy";
import { reviewNotesJa } from "@/lib/review-note-copy";

interface CheckedDraft {
  confidenceFlags: Record<string, string>;
  reviewNotes: string[];
}

/** What the seller should compare with the item in hand; red only for values nobody stated. */
export function DraftChecks({ draft, specifics }: { draft: CheckedDraft; specifics: Record<string, string | null> }) {
  const guesses = guessedAspects(draft.reviewNotes, specifics);
  const unknown = Object.entries(draft.confidenceFlags)
    .filter(([field, level]) => field !== "authenticity" && level !== "confirmed")
    .map(([field]) => FIELD_LABEL_JA[field] ?? field);
  const notes = reviewNotesJa(draft.reviewNotes);
  return (
    <>
      {guesses.length > 0 && (
        <div className="auth-error" role="alert" style={{ marginTop: "1rem" }}>
          <strong>推測で入れた内容です。</strong>BASE には書いていません。実物と違うときは、上の欄を直してください。
          <ul style={{ margin: "0.5rem 0 0", paddingLeft: "1.2rem" }}>
            {guesses.map((g) => (
              <li key={g.name}>
                {aspectWord(g.name)}: {guessWords(g)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ul className="inventory-detail-hint" style={{ margin: "1rem 0 0", paddingLeft: "1.2rem" }}>
        {unknown.length > 0 && <li>BASE の「{unknown.join("」「")}」の欄からは分かりませんでした。上の欄に入っていれば、説明文などから入れたものです。</li>}
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
        <li>本物かどうかは、機械では確かめていません。</li>
      </ul>
    </>
  );
}

/** The BASE title and description seem to be about two products (core's otherProductNames). */
export function OtherProduct({ names }: { names?: string[] }) {
  if (!names || names.length === 0) return null;
  return (
    <div className="auth-error" role="alert">
      <strong>商品名と説明文が、別の商品のように見えます。</strong>
      <div>
        商品名の言葉が説明文に見つからず、説明文には「{names.join("」「")}」とあります。違う商品のまま eBay に出すと、返品や返金につながります。間違っているほうを直してください。同じ商品なら、このまま進めて大丈夫です。
      </div>
    </div>
  );
}

/** A reason from ebayRefusalJa: its line breaks kept, eBay's own pages tappable. */
export function RefusalText({ text }: { text: string }) {
  return (
    <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
      {splitEbayLinks(text).map((p, i) =>
        p.href ? (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer">
            {p.text}
          </a>
        ) : (
          p.text
        ),
      )}
    </span>
  );
}

/** Why eBay (or this service) did not list it after the last approval. */
export function LastRefusal({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return (
    <div className="auth-error" role="alert">
      <strong>前回は eBay に出せませんでした。</strong>
      <div>
        <RefusalText text={reason} />
      </div>
      <div>直したら、もう一度承認してください。</div>
    </div>
  );
}
