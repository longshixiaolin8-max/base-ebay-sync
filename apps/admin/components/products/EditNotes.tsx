/** Beside a field being typed whose saved text changed meanwhile: saving would replace that change. */
export function ChangedMeanwhile({ now, onUse }: { now: string; onUse: () => void }) {
  const text = now.replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").trim();
  return (
    <div className="product-edit-note" data-note="changed" role="status">
      <p>打っている間に、この欄の内容がほかで変わりました。このまま保存すると、打った内容で置きかわります。</p>
      <p className="product-edit-note-now">今の内容: {text || "(空)"}</p>
      <button type="button" className="secondary" onClick={onUse}>
        今の内容を使う
      </button>
    </div>
  );
}

/** BASE did not take the Japanese just saved. It is still in the form, to be sent again. */
export function RefusedByBase({ why, arrived, onReread }: { why: "conflict" | "failed"; arrived: boolean; onReread: () => void }) {
  return (
    <div className="product-edit-note" data-note="refused" role="status">
      {why === "failed" ? (
        <p>BASE に保存できませんでした。打った日本語は、上の欄に残してあります。少し待ってから、もう一度保存してください。</p>
      ) : arrived ? (
        <p>BASE の新しい内容を読み込みました。打った日本語は、上の欄に残してあります。中身を確かめてから、もう一度保存してください。</p>
      ) : (
        <>
          <p>
            BASE で先に変更されていたため、日本語はまだ保存していません。打った日本語は、上の欄に残してあります。BASE の変更が届くまで数分かかります。届いたら、もう一度保存してください。
          </p>
          <button type="button" className="secondary" onClick={onReread}>
            BASE の変更が届いたか読み直す
          </button>
        </>
      )}
    </div>
  );
}
