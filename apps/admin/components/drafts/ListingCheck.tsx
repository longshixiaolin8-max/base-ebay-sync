import { EBAY_LISTING_TIPS, isEmptyDetail, listingGaps, wordsForTitle } from "@/lib/selling-steps";

interface ListingCheckProps {
  photos: number;
  onBase: boolean;
  title: string;
  /** As typed on the screen, saved or not. */
  itemSpecifics: Record<string, string | null>;
  /** Asked for elsewhere on the screen (required), or not stated by the seller (guessed). */
  required: readonly string[];
  guessed: readonly string[];
}

/** Before a listing goes to eBay: what would help it sell. It never stops the approval. */
export function ListingCheck({ photos, onBase, title, itemSpecifics, required, guessed }: ListingCheckProps) {
  const details = Object.entries(itemSpecifics);
  const gaps = listingGaps({
    photos,
    onBase,
    english: {
      title,
      emptyDetails: details.filter(([name, value]) => isEmptyDetail(value) && !required.includes(name)).map(([name]) => name),
      titleWords: wordsForTitle(title, Object.fromEntries(details.filter(([name]) => !guessed.includes(name)))),
    },
  });
  if (gaps.length === 0) return null;
  return (
    <section className="card card-pad listing-check">
      <div className="section-eyebrow">もっと売れやすくするには</div>
      <p className="draft-editor-readonly-note">このままでも出品できます。直すなら、上から順がおすすめです。</p>
      <ol className="selling-steps">
        {gaps.map((g) => (
          <li key={g.id}>
            <strong>{g.what}</strong>
            <p>
              {g.why}
              {g.id === "photos" && "足すと英語の文は作り直されるので、題名より先に足してください。"}
            </p>
          </li>
        ))}
      </ol>
      <p className="draft-editor-readonly-note">
        <a href={EBAY_LISTING_TIPS} target="_blank" rel="noreferrer">eBay の案内（英語）</a>をもとにしています。
      </p>
    </section>
  );
}
