"use client";

import { useEffect, useState } from "react";
import { apiErrorText, apiDelete, apiGet, apiPost } from "@/lib/api-client";
import { previewLayout, type LayoutProposal, type LayoutView } from "@/lib/writing-style";
import { blankHint } from "@/lib/seller-blank";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";

/**
 * 商品説明の書き方: the shop's own layout for BASE descriptions, with blanks ({サイズ} …) the
 * app fills for each listing. Three ways to get one, all plain program on the server (no AI):
 *  - paste the shop's usual description or template: its sections become blanks;
 *  - read the shop's own BASE products: the layout most of them follow;
 *  - for a new shop: proposals made for this shop only (another shop's saved layout is never
 *    offered), with 〔…〕 left for facts only the shop knows.
 * Whatever is chosen only fills the boxes; nothing is saved until the seller presses 保存.
 */
export function WritingStyleSection(props: {
  /** Puts text into the BASE / eBay 定型文 boxes below (not saved yet). */
  fillClosing: (text: string) => void;
  fillEbay: (text: string) => void;
}) {
  const [saved, setSaved] = useState<LayoutView | null>(null);
  const [layout, setLayout] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<null | "save" | "delete" | "sample" | "learn" | "proposals">(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sample, setSample] = useState("");
  const [found, setFound] = useState<{ from: string; layout: string | null; closing: string | null } | null>(null);
  const [proposals, setProposals] = useState<LayoutProposal[] | null>(null);

  useEffect(() => {
    apiGet<{ layout: LayoutView | null }>("/admin/templates/layout")
      .then(({ layout: l }) => {
        setSaved(l);
        setLayout(l?.layout ?? "");
      })
      .catch((err) => setError(apiErrorText(err)))
      .finally(() => setLoading(false));
  }, []);

  async function run<T>(kind: NonNullable<typeof working>, fn: () => Promise<T>): Promise<T | null> {
    setWorking(kind);
    setError(null);
    setNotice(null);
    try {
      return await fn();
    } catch (err) {
      setError(apiErrorText(err));
      return null;
    } finally {
      setWorking(null);
    }
  }

  async function save() {
    const res = await run("save", () => apiPost<{ layout: LayoutView }>("/admin/templates/layout", { layout }));
    if (res) {
      setSaved(res.layout);
      setLayout(res.layout.layout);
      setNotice("保存しました。出品画面の「書き方に合わせて整える」で使えます。");
    }
  }

  async function remove() {
    if (!window.confirm("書き方を削除しますか?")) return;
    const res = await run("delete", () => apiDelete("/admin/templates/layout"));
    if (res !== null) {
      setSaved(null);
      setLayout("");
      setNotice("削除しました。");
    }
  }

  async function fromSample() {
    const res = await run("sample", () => apiPost<{ layout: string; closing: string }>("/admin/templates/layout/from-sample", { sample }));
    if (res) setFound({ from: "貼り付けた文", layout: res.layout, closing: res.closing || null });
  }

  async function learn() {
    const res = await run("learn", () =>
      apiGet<{ descriptions: number; structured: number; layout: string | null; closing: string | null }>("/admin/templates/layout/learn"),
    );
    if (!res) return;
    if (!res.layout && !res.closing) {
      setFound(null);
      setNotice(
        res.descriptions < 3
          ? "BASE の商品が3件以上取り込まれると、書き方を学べます。"
          : `BASE の商品 ${res.descriptions} 件を読みましたが、共通する書き方は見つかりませんでした。下の「おすすめの書き方」から選べます。`,
      );
      return;
    }
    setFound({ from: `BASE の商品 ${res.descriptions} 件(項目のある説明 ${res.structured} 件)`, layout: res.layout, closing: res.closing });
  }

  async function propose() {
    const res = await run("proposals", () => apiGet<{ proposals: LayoutProposal[] }>("/admin/templates/layout/proposals"));
    if (res) setProposals(res.proposals);
  }

  function chooseProposal(p: LayoutProposal) {
    setLayout(p.layout);
    props.fillClosing(p.closing);
    props.fillEbay(p.ebay);
    setNotice("書き方・BASE の定型文・eBay の定型文に入れました。〔 〕の部分をお店の内容に書き換えてから、それぞれ保存してください。");
  }

  const changed = layout.trim() !== (saved?.layout ?? "").trim();
  useUnsavedGuard(changed);

  return (
    <section className="card card-pad templates-section writing-style">
      <h2>商品説明の書き方(BASE)</h2>
      <p className="inventory-detail-hint">
        商品ごとの説明・サイズ・素材・状態などを、お店の決まった形に並べます。{"{本文}"} に商品ごとの説明、{"{サイズ}"} {"{素材}"} {"{状態}"}{" "}
        などに、出品画面で入れた内容が入ります(書いていない項目は見出しごと省きます)。
      </p>

      {loading ? (
        <p className="inventory-detail-hint">読み込んでいます…</p>
      ) : (
        <>
          <div className="writing-style-ways">
            <details>
              <summary>いつもの説明・テンプレを貼り付けて学ぶ</summary>
              <p className="inventory-detail-hint">BASE や eBay で使っている説明文やテンプレをそのまま貼り付けてください。見出しや「サイズ：」などの項目を読み取ります。</p>
              <textarea rows={6} value={sample} onChange={(e) => setSample(e.target.value)} aria-label="いつもの説明文" />
              <button type="button" className="secondary" disabled={working !== null || !sample.trim()} onClick={() => void fromSample()}>
                {working === "sample" ? "読み取っています…" : "この文から書き方を作る"}
              </button>
            </details>
            <button type="button" className="secondary" disabled={working !== null} onClick={() => void learn()}>
              {working === "learn" ? "読んでいます…" : "BASE の商品の説明から学ぶ"}
            </button>
            <button type="button" className="secondary" disabled={working !== null} onClick={() => void propose()}>
              {working === "proposals" ? "作っています…" : "おすすめの書き方から選ぶ(はじめての方)"}
            </button>
          </div>

          {found && (
            <div className="templates-suggest-result">
              <p className="inventory-detail-hint">{found.from}から見つけた書き方です。入れただけでは保存されません。</p>
              {found.layout && <pre className="writing-style-preview">{found.layout}</pre>}
              {found.layout && (
                <button type="button" className="secondary" onClick={() => setLayout(found.layout!)}>
                  この書き方を入れる
                </button>
              )}
              {found.closing && (
                <>
                  <p className="inventory-detail-hint">毎回同じ文(BASE の定型文に入れて、説明の最後に付けます):</p>
                  <pre className="writing-style-preview">{found.closing}</pre>
                  <button type="button" className="secondary" onClick={() => props.fillClosing(found.closing!)}>
                    BASE の定型文に入れる
                  </button>
                </>
              )}
            </div>
          )}

          {proposals && (
            <div className="writing-style-proposals">
              <p className="inventory-detail-hint">
                このお店のために作った書き方です。ほかのお店で使われているものは出しません。買う人が知りたいこと(サイズ・素材・傷も含めた状態・付属品・発送)が入っています。
              </p>
              {proposals.map((p, i) => (
                <div key={p.layout} className="writing-style-proposal">
                  <h3>案 {i + 1}</h3>
                  <pre className="writing-style-preview">{previewLayout(p.layout)}</pre>
                  <pre className="writing-style-preview writing-style-closing">{p.closing}</pre>
                  <details>
                    <summary>eBay 用(英語)</summary>
                    <pre className="writing-style-preview">{p.ebay}</pre>
                  </details>
                  <button type="button" className="secondary" onClick={() => chooseProposal(p)}>
                    この案を使う
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            rows={8}
            value={layout}
            onChange={(e) => {
              setLayout(e.target.value);
              setError(null);
            }}
            aria-label="商品説明の書き方"
            placeholder={"例:\n{本文}\n\n【サイズ】\n{サイズ}\n【素材】\n{素材}\n【状態】\n{状態}"}
          />
          {blankHint(layout) && <p className="inventory-detail-hint">{blankHint(layout)}</p>}
          {error && (
            <p className="new-listing-field-error" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className="templates-notice" role="status">
              {notice}
            </p>
          )}
          <div className="templates-actions">
            <span className="inventory-detail-hint">使える項目: {"{本文} {ブランド} {型番} {サイズ} {素材} {色} {付属品} {状態} {補足}"}</span>
            {saved && (
              <button type="button" className="ghost" disabled={working !== null} onClick={() => void remove()}>
                削除
              </button>
            )}
            <button type="button" disabled={working !== null || !changed || !layout.trim()} onClick={() => void save()}>
              {working === "save" ? "保存しています…" : "保存"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** The eBay 定型文's own helper: the shop's usual English text, read from its eBay listings. */
export function EbayLearnButton(props: { fill: (text: string) => void }) {
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function learn() {
    setWorking(true);
    setMessage(null);
    try {
      const res = await apiGet<{ listings: number; body: string | null }>("/admin/templates/ebay-suggestion");
      if (res.body) {
        props.fill(res.body);
        setMessage(`eBay の出品 ${res.listings} 件に共通する文を入れました(保存はまだしません)。`);
      } else {
        setMessage(
          res.listings < 3
            ? "eBay の出品が3件以上あると、共通する文を探せます(このサービスが作った出品と、Seller Hub など API の外で作った出品は読めません)。"
            : `eBay の出品 ${res.listings} 件に、共通する英語の文は見つかりませんでした。`,
        );
      }
    } catch (err) {
      setMessage(apiErrorText(err));
    } finally {
      setWorking(false);
    }
  }
  return (
    <div className="templates-suggest">
      <button type="button" className="secondary" disabled={working} onClick={() => void learn()}>
        {working ? "読んでいます…" : "eBay の出品から学ぶ"}
      </button>
      {message && <p className="inventory-detail-hint">{message}</p>}
    </div>
  );
}
