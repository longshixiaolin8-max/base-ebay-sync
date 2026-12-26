"use client";

import { useEffect, useRef, useState } from "react";
import { descriptionHtml, plainDescription } from "@/lib/plain-description";

/**
 * The English description, edited as plain lines. HTML that plain lines cannot hold is edited
 * as HTML, as before. `value` and `onChange` are always HTML.
 */
export function EnglishDescriptionField({ value, onChange }: { value: string; onChange: (html: string) => void }) {
  const [plain, setPlain] = useState(() => plainDescription(value));
  const written = useRef(value);
  // Typing something and taking it back is no change, however the HTML was spaced.
  const source = useRef({ html: value, text: plain?.text });

  // A new value from outside (saved, reset, made again): read it afresh.
  useEffect(() => {
    if (value === written.current) return;
    written.current = value;
    const next = plainDescription(value);
    setPlain(next);
    source.current = { html: value, text: next?.text };
  }, [value]);

  if (!plain) {
    return (
      <label className="specifics-field">
        <span>説明(HTML)</span>
        <textarea rows={6} value={value} onChange={(e) => onChange(e.target.value)} />
        <small className="inventory-detail-hint">表や太字などの飾りがあるため、HTML のまま直します。&lt; と &gt; で囲まれた部分は消さないでください。</small>
      </label>
    );
  }
  return (
    <label className="specifics-field">
      <span>説明</span>
      <textarea
        rows={10}
        value={plain.text}
        onChange={(e) => {
          const next = { ...plain, text: e.target.value };
          setPlain(next);
          written.current = next.text === source.current.text ? source.current.html : descriptionHtml(next);
          onChange(written.current);
        }}
      />
      <small className="inventory-detail-hint">
        「■」で始まる行は見出し、「・」で始まる行は箇条書きになります。
        {plain.original && "この下に、BASE の日本語の説明がそのまま付きます(ここでは直せません)。"}
      </small>
    </label>
  );
}
