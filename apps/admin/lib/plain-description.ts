/**
 * The English description as plain lines, so a seller can correct it without reading HTML:
 * "■ " a heading, "・" a list item, a blank line between paragraphs. Only HTML that comes back
 * exactly the same is offered this way; anything richer (tables, bold, links) stays HTML, so
 * nothing the seller did not touch is ever lost.
 */
export interface PlainDescription {
  text: string;
  /** The Japanese quoted at the end. It comes from BASE and is not edited here. */
  original: string;
}

const ORIGINAL = "<h3>Original description (Japanese)</h3>";
const HEADING = "■ ";
const ITEM = "・";

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, "&");
const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Spacing and quote spelling aside. Tags stay apart from typed "&lt;", so a lost tag is noticed. */
const comparable = (html: string) =>
  html.replace(/<br\s*\/?>/gi, "<br>").replace(/>\s+/g, ">").replace(/\s+</g, "<").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();

function toText(html: string): string | null {
  const out: string[] = [];
  let rest = html.trim();
  while (rest) {
    const block = /^<(h[1-4]|p|ul)>([\s\S]*?)<\/\1>\s*/i.exec(rest);
    if (!block) return null;
    const [whole, tag, inner] = block as unknown as [string, string, string];
    if (tag.toLowerCase() === "ul") out.push([...inner.matchAll(/<li>([\s\S]*?)<\/li>/gi)].map((m) => ITEM + decode(m[1]!.trim())).join("\n"));
    else if (tag.toLowerCase() === "p") out.push(decode(inner.replace(/<br\s*\/?>\s*/gi, "\n").trim()));
    else out.push(HEADING + decode(inner.trim()));
    rest = rest.slice(whole.length);
  }
  return out.join("\n\n");
}

/** The seller's lines back as HTML. Everything typed is text: a "<" stays a "<". */
export function descriptionHtml({ text, original }: PlainDescription): string {
  let html = "";
  let items: string[] = [];
  let lines: string[] = [];
  let headings = 0;
  const flush = () => {
    if (items.length > 0) html += `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`;
    if (lines.length > 0) html += `<p>${lines.join("<br>")}</p>`;
    items = [];
    lines = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("■")) {
      flush();
      const tag = headings++ === 0 ? "h2" : "h3";
      const words = line.slice(1).trim();
      if (words) html += `<${tag}>${encode(words)}</${tag}>`;
    } else if (line.startsWith(ITEM)) {
      if (lines.length > 0) flush();
      const words = line.slice(1).trim();
      if (words) items.push(encode(words));
    } else if (!line) {
      flush();
    } else {
      if (items.length > 0) flush();
      lines.push(encode(line));
    }
  }
  flush();
  return html + original;
}

/** Null when the HTML holds something plain lines cannot. */
export function plainDescription(html: string): PlainDescription | null {
  const at = html.indexOf(ORIGINAL);
  const original = at >= 0 ? html.slice(at) : "";
  const text = toText(at >= 0 ? html.slice(0, at) : html);
  if (text === null) return null;
  const plain = { text, original };
  return comparable(descriptionHtml(plain)) === comparable(html) ? plain : null;
}
