"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { allDutiesOnBuyer, DUTY_WORDING, ebayTemplateFor, htmlText } from "@/lib/duty-wording";
import type { ListingTemplate } from "@/lib/new-listing";

const DUTY_POLICY = "https://export.ebay.com/jp/policies/shipping-policy-for-packages-from-japan-and-korea-to-the-united-states/";

function Why({ sentences }: { sentences: string[] }) {
  return (
    <>
      <p>
        <strong>関税はすべて買い手が払う、と読める英文があります。</strong>
        日本からアメリカなどへ送る多くの商品は、eBay の決まりで、出品者が関税を先に払います。eBay はその買い手に、あとから払うものはないと案内します。この文と食い違うので、もめごとのもとになります（
        <a href={DUTY_POLICY} target="_blank" rel="noreferrer">
          eBay の案内
        </a>
        ）。
      </p>
      <ul lang="en">
        {sentences.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
    </>
  );
}

/** Under the box of an English fixed text. The correction is only put in the box. */
export function DutyWordingHint({ body, onFix }: { body: string; onFix: () => void }) {
  const sentences = allDutiesOnBuyer(body);
  if (sentences.length === 0) return null;
  return (
    <div className="duty-note" role="status">
      <Why sentences={sentences} />
      <p>直した文の例:</p>
      <p lang="en">{DUTY_WORDING}</p>
      <button type="button" className="secondary" onClick={onFix}>
        この文に入れ替える(保存はまだしません)
      </button>
    </div>
  );
}

/** Before a listing goes to eBay: the same, for its description and the fixed text added to it. */
export function DutyWordingCheck({ descriptionHtml, categoryId }: { descriptionHtml: string; categoryId: string | null }) {
  const [templates, setTemplates] = useState<ListingTemplate[]>([]);
  useEffect(() => {
    let live = true;
    apiGet<{ templates: ListingTemplate[] }>("/admin/templates")
      .then((r) => live && setTemplates(r.templates))
      .catch(() => undefined); // only a hint
    return () => {
      live = false;
    };
  }, []);
  const template = ebayTemplateFor(templates, categoryId)?.body ?? "";
  const own = htmlText(descriptionHtml);
  if (allDutiesOnBuyer(`${own}\n${template}`).length === 0) return null;
  const inTemplate = allDutiesOnBuyer(template);
  return (
    <section className="card card-pad duty-note" role="status">
      <Why sentences={[...new Set([...allDutiesOnBuyer(own), ...inTemplate])]} />
      <p>
        {inTemplate.length > 0 ? (
          <>
            <Link href="/templates/">「定型文」</Link>の画面で、ボタンを押すと直せます。
          </>
        ) : (
          "BASE の説明文の、関税についての文を直すと、英語の文も作り直せます。"
        )}
      </p>
    </section>
  );
}
