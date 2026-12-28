"use client";

import { useCallback, useEffect, useState } from "react";
import { apiErrorText, apiDelete, apiGet, apiPost } from "@/lib/api-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { PageHeader } from "@/components/ui/PageHeader";
import { type ListingTemplate } from "@/lib/new-listing";
import { EbayLearnButton, WritingStyleSection } from "@/components/templates/WritingStyleSection";
import { DutyWordingHint } from "@/components/templates/DutyWordingNote";
import { withDutyWording } from "@/lib/duty-wording";
import { blankHint } from "@/lib/seller-blank";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";

/**
 * V2 専用テンプレート: the shop's fixed text (shipping, payment, care notes) added to every
 * description. BASE gets the Japanese one when a product is listed from this app; eBay gets
 * the English one (per category if the shop wants) every time a listing is sent.
 *
 * The suggestion is found by counting the lines most of the shop's own BASE descriptions
 * share: no AI, nothing invented. It is only filled into the box; the seller saves it.
 */

interface Suggestion {
  descriptions: number;
  body: string | null;
  lines: Array<{ line: string; count: number }>;
}

const BASE_MAX = 2000;

function TemplateEditor({
  title,
  hint,
  initial,
  placeholder,
  saving,
  onSave,
  onDelete,
  error,
  saved,
  fill,
  children,
}: {
  title: string;
  hint: string;
  initial: string;
  placeholder: string;
  saving: boolean;
  onSave: (body: string) => void;
  onDelete?: () => void;
  /** The last save of this template: refused (why) or done, shown under the box. */
  error?: string | null;
  saved?: string | null;
  /** Text put into the box from elsewhere on the page (a learned or proposed text); n changes each time. */
  fill?: { text: string; n: number } | null;
  children?: (fill: (text: string) => void) => React.ReactNode;
}) {
  const [body, setBody] = useState(initial);
  // The text the last save was tried with: its refusal is shown only until the text changes.
  const [tried, setTried] = useState<string | null>(null);
  useEffect(() => setBody(initial), [initial]);
  useEffect(() => {
    if (fill) setBody(fill.text);
  }, [fill]);
  const changed = body.trim() !== initial.trim();
  useUnsavedGuard(changed);
  return (
    <section className="card card-pad templates-section">
      <h2>{title}</h2>
      <p className="inventory-detail-hint">{hint}</p>
      {children?.(setBody)}
      <textarea rows={6} value={body} placeholder={placeholder} onChange={(e) => setBody(e.target.value)} aria-label={title} />
      <DutyWordingHint body={body} onFix={() => setBody(withDutyWording(body))} />
      {blankHint(body) && <p className="inventory-detail-hint">{blankHint(body)}</p>}
      {error && (tried === null || tried === body) && (
        <p className="new-listing-field-error" role="alert">
          {error}
        </p>
      )}
      {saved && !changed && (
        <p className="templates-notice" role="status">
          {saved}
        </p>
      )}
      <div className="templates-actions">
        <span className="inventory-detail-hint">
          {body.length} / {BASE_MAX} 文字
        </span>
        {onDelete && initial && (
          <button type="button" className="ghost" disabled={saving} onClick={onDelete}>
            削除
          </button>
        )}
        <button type="button" disabled={saving || !changed || body.trim() === ""} onClick={() => {
            setTried(body);
            onSave(body);
          }}
        >
          {saving ? "保存しています…" : "保存"}
        </button>
      </div>
    </section>
  );
}

export default function TemplatesPage() {
  const { ready } = useRequireAuth();
  const [templates, setTemplates] = useState<ListingTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [baseFill, setBaseFill] = useState<{ text: string; n: number } | null>(null);
  const [ebayFill, setEbayFill] = useState<{ text: string; n: number } | null>(null);
  /** A refused save, kept with the template it was for ("base:", "ebay:139973"). */
  const [saveError, setSaveError] = useState<{ key: string; message: string } | null>(null);
  const [savedNote, setSavedNote] = useState<{ key: string; message: string } | null>(null);
  const errorFor = (channel: string, category: string) => (saveError?.key === `${channel}:${category}` ? saveError.message : null);
  const savedFor = (channel: string, category: string) => (savedNote?.key === `${channel}:${category}` ? savedNote.message : null);

  const load = useCallback(async () => {
    const { templates: list } = await apiGet<{ templates: ListingTemplate[] }>("/admin/templates");
    setTemplates(list);
  }, []);

  const open = useCallback(() => {
    setError(null);
    load().catch((err) => setError(apiErrorText(err)));
  }, [load]);

  useEffect(() => {
    if (ready) open();
  }, [ready, open]);

  async function save(channel: "base" | "ebay", ebayCategoryId: string, body: string) {
    setSaving(true);
    setError(null);
    setSaveError(null);
    setSavedNote(null);
    setNotice(null);
    try {
      await apiPost("/admin/templates", { channel, ebayCategoryId, body });
      await load();
      setSavedNote({
        key: `${channel}:${ebayCategoryId}`,
        message: channel === "base" ? "保存しました。次に出品する商品から付きます。" : "保存しました。次に eBay へ出品・更新するときから付きます。",
      });
      if (ebayCategoryId === newCategory) setNewCategory("");
    } catch (err) {
      setSaveError({ key: `${channel}:${ebayCategoryId}`, message: apiErrorText(err) });
    } finally {
      setSaving(false);
    }
  }

  async function remove(t: ListingTemplate) {
    if (!window.confirm("この定型文を削除しますか?")) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiDelete(`/admin/templates/${t.id}`);
      await load();
      setNotice("削除しました。");
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function suggest() {
    setSuggesting(true);
    setError(null);
    try {
      setSuggestion(await apiGet<Suggestion>("/admin/templates/suggestion"));
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setSuggesting(false);
    }
  }

  if (!ready || templates === null) {
    return (
      <>
        <Topbar />
        <div className="page">{error ? <LoadFailed onRetry={open} /> : <SkeletonRows count={3} />}</div>
      </>
    );
  }

  const base = templates.find((t) => t.channel === "base");
  const ebayGeneral = templates.find((t) => t.channel === "ebay" && t.ebayCategoryId === "");
  const ebayByCategory = templates.filter((t) => t.channel === "ebay" && t.ebayCategoryId !== "");

  return (
    <>
      <Topbar />
      <div className="page templates-page">
        <PageHeader title="定型文と書き方" lead="商品説明の並べ方(書き方)と、送料・発送・支払いの案内など毎回同じ文(定型文)を、お店ごとに登録できます。いつもの説明から学ぶことも、はじめての方はおすすめから選ぶこともできます。商品の状態(新品・傷あり など)は商品ごとに選ぶので、定型文には書きません。" />

        {error && (
          <p className="new-listing-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="templates-notice" role="status">
            {notice}
          </p>
        )}

        <WritingStyleSection
          fillClosing={(text) => setBaseFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))}
          fillEbay={(text) => setEbayFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))}
        />

        <TemplateEditor
          title="BASE の定型文(日本語)"
          fill={baseFill}
          hint="このアプリから出品するとき、説明と【商品の状態】の後に付きます。出品画面で商品ごとに外すこともできます。"
          initial={base?.body ?? ""}
          placeholder={"例:\nご覧いただきありがとうございます。\n発送はご入金確認後3営業日以内に行います。"}
          saving={saving}
          onSave={(body) => void save("base", "", body)}
          error={errorFor("base", "")}
          saved={savedFor("base", "")}
          onDelete={base ? () => void remove(base) : undefined}
        >
          {(fill) => (
            <div className="templates-suggest">
              <button type="button" className="secondary" disabled={suggesting} onClick={() => void suggest()}>
                {suggesting ? "探しています…" : "いつもの説明文から探す"}
              </button>
              {suggestion && (
                <div className="templates-suggest-result">
                  {suggestion.body ? (
                    <>
                      <p className="inventory-detail-hint">
                        BASE の商品 {suggestion.descriptions} 件の説明から、多くの商品に共通する文を見つけました(数字は入っている商品の数)。
                      </p>
                      <ul>
                        {suggestion.lines.map((l) => (
                          <li key={l.line}>
                            {l.line}
                            <span className="inventory-detail-hint"> ({l.count}件)</span>
                          </li>
                        ))}
                      </ul>
                      <button type="button" className="secondary" onClick={() => fill(suggestion.body!)}>
                        この内容を入れる(保存はまだしません)
                      </button>
                    </>
                  ) : (
                    <p className="inventory-detail-hint">
                      {suggestion.descriptions < 3
                        ? "BASE の商品が3件以上取り込まれると、共通する文を探せます。"
                        : `BASE の商品 ${suggestion.descriptions} 件の説明に、共通する文は見つかりませんでした。`}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </TemplateEditor>

        <TemplateEditor
          title="eBay の定型文(英語)"
          hint="eBay へ出品・更新するとき、英語の説明の最後に付きます。保存した後は、各商品が次に eBay へ送られるときから反映されます。確認待ちの下書きには入りません。"
          initial={ebayGeneral?.body ?? ""}
          placeholder={"e.g.\nShips from Japan with tracking.\nPlease contact us with any questions."}
          saving={saving}
          onSave={(body) => void save("ebay", "", body)}
          error={errorFor("ebay", "")}
          saved={savedFor("ebay", "")}
          onDelete={ebayGeneral ? () => void remove(ebayGeneral) : undefined}
          fill={ebayFill}
        >
          {(fill) => <EbayLearnButton fill={fill} />}
        </TemplateEditor>

        {ebayByCategory.map((t) => (
          <TemplateEditor
            key={t.id}
            title={`eBay カテゴリ ${t.ebayCategoryId} の定型文`}
            hint="このカテゴリの商品には、上の eBay の定型文の代わりにこちらが付きます。"
            initial={t.body}
            placeholder=""
            saving={saving}
            onSave={(body) => void save("ebay", t.ebayCategoryId, body)}
            error={errorFor("ebay", t.ebayCategoryId)}
          saved={savedFor("ebay", t.ebayCategoryId)}
            onDelete={() => void remove(t)}
          />
        ))}

        <details className="card card-pad templates-more">
          <summary>eBay のカテゴリごとに分ける(上級者向け)</summary>
          <p className="inventory-detail-hint">カテゴリ番号は、「確認待ち」で商品を開くと、「カテゴリ」のところに出ています(「使用中」と付いているものの番号です)。</p>
          <label>
            eBay カテゴリ番号
            <input type="text" inputMode="numeric" value={newCategory} onChange={(e) => setNewCategory(e.target.value.replace(/[^\d]/g, ""))} placeholder="例: 139973" />
          </label>
          {newCategory && (
            <TemplateEditor
              title={`eBay カテゴリ ${newCategory} の定型文`}
              hint="保存すると、このカテゴリの商品に付きます。"
              initial=""
              placeholder="English text for this category"
              saving={saving}
              onSave={(body) => void save("ebay", newCategory, body)}
              error={errorFor("ebay", newCategory)}
            />
          )}
        </details>
      </div>
    </>
  );
}
