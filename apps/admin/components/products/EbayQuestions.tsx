"use client";

import { useState } from "react";
import type { EbayReadiness } from "@/lib/new-listing";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";

/**
 * 出品時点で eBay に必要な情報: what eBay's rules still need for this listing, asked on the
 * listing screen so the eBay draft never waits in 確認待ち. English for title words the
 * dictionary does not know, eBay's required item specifics (eBay's own choices), and what to
 * fix in the title or description. Nothing here is guessed for the seller.
 */
export function EbayQuestions({
  readiness,
  checking,
  disabled,
  onCheck,
  onAnswer,
}: {
  /** null: not checked since the last change. */
  readiness: EbayReadiness | null;
  checking: boolean;
  disabled: boolean;
  onCheck: () => void;
  onAnswer: (answers: { words: Record<string, string>; aspects: Record<string, string> }) => void;
}) {
  const [words, setWords] = useState<Record<string, string>>({});
  const [aspects, setAspects] = useState<Record<string, string>>({});
  const asks = readiness && !readiness.ok ? readiness.words.length + readiness.aspects.length : 0;
  const filled =
    (readiness?.words ?? []).some((w) => (words[w] ?? "").trim() !== "") || (readiness?.aspects ?? []).some((a) => (aspects[a.name] ?? "").trim() !== "");
  useUnsavedGuard(asks > 0 && filled);

  return (
    <section className="card card-pad ebay-questions" aria-labelledby="ebay-questions-title">
      <h2 id="ebay-questions-title">
        eBay に必要な情報
      </h2>
      {readiness === null ? (
        <>
          <p className="inventory-detail-hint">eBay に出すのに足りない情報がないか、出品の前に確かめます。足りないものはここで聞きます(出品後に止まりません)。</p>
          <button type="button" className="secondary" disabled={disabled || checking} onClick={onCheck}>
            {checking ? "確認しています…" : "eBay に出せるか確認する"}
          </button>
        </>
      ) : readiness.ok ? (
        <p className="ebay-questions-ok" role="status">
          eBay に必要な情報はそろっています。このまま出品できます。
        </p>
      ) : (
        <form
          className="ebay-questions-form"
          onSubmit={(e) => {
            e.preventDefault();
            const pick = (keys: string[], values: Record<string, string>) =>
              Object.fromEntries(keys.map((k) => [k, (values[k] ?? "").trim()]).filter(([, v]) => v !== ""));
            onAnswer({
              words: pick(readiness.words, words),
              aspects: pick(
                readiness.aspects.map((a) => a.name),
                aspects,
              ),
            });
          }}
        >
          {readiness.fixes.length > 0 && (
            <div className="ebay-questions-fixes">
              <p>上の入力欄で直してください:</p>
              <ul>
                {readiness.fixes.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          )}

          {readiness.words.length > 0 && (
            <fieldset>
              <legend>商品名の英語</legend>
              <p className="inventory-detail-hint">辞書にない言葉です。英語で書いてください(英字だけ。一度書けば、このお店では次から聞きません)。</p>
              {readiness.words.map((w) => (
                <label key={w} className="specifics-field">
                  <span>「{w}」</span>
                  <input type="text" maxLength={40} placeholder="英語で(英字のみ)" value={words[w] ?? ""} onChange={(e) => setWords({ ...words, [w]: e.target.value })} />
                </label>
              ))}
            </fieldset>
          )}

          {readiness.aspects.length > 0 && (
            <fieldset>
              <legend>eBay の必須項目</legend>
              <p className="inventory-detail-hint">このカテゴリで eBay が必ず求める項目です(項目名は eBay の英語のままです)。</p>
              {readiness.aspects.map((a) => {
                const id = `ebay-aspect-${a.name}`;
                return (
                  <label key={a.name} htmlFor={id} className="specifics-field">
                    <span>{a.name}</span>
                    {a.selectionOnly && a.values.length > 0 ? (
                      <select id={id} value={aspects[a.name] ?? ""} onChange={(e) => setAspects({ ...aspects, [a.name]: e.target.value })}>
                        <option value="">選んでください</option>
                        {a.values.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <>
                        <input
                          id={id}
                          type="text"
                          maxLength={65}
                          list={a.values.length > 0 ? `${id}-list` : undefined}
                          placeholder="英語で"
                          value={aspects[a.name] ?? ""}
                          onChange={(e) => setAspects({ ...aspects, [a.name]: e.target.value })}
                        />
                        {a.values.length > 0 && (
                          <datalist id={`${id}-list`}>
                            {a.values.map((v) => (
                              <option key={v} value={v} />
                            ))}
                          </datalist>
                        )}
                      </>
                    )}
                  </label>
                );
              })}
            </fieldset>
          )}

          <div className="ebay-questions-actions">
            {asks > 0 && (
              <button type="submit" disabled={disabled || checking || !filled}>
                {checking ? "確認しています…" : "保存してもう一度確認"}
              </button>
            )}
            <button type="button" className="ghost" disabled={disabled || checking} onClick={onCheck}>
              {asks > 0 ? "確認し直す" : "直したので確認し直す"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
