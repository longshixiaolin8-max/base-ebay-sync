/**
 * A number as a seller types it: "３，０００円", "¥3,000", "12.5%". null when the box is empty
 * (which is not 0), "invalid" for anything else, a minus included.
 */
export function typedNumber(text: string): number | null | "invalid" {
  const plain = text
    .normalize("NFKC")
    .replace(/\s/g, "")
    .replace(/^[¥\\$]/, "")
    .replace(/[円%]$/, "");
  if (plain === "") return text.trim() === "" ? null : "invalid";
  // Commas only where thousands are parted: "1,5" may mean 1.5.
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(plain)) return "invalid";
  return Number(plain.replaceAll(",", ""));
}

/**
 * The same number in plain digits ("６.６%" → "6.6"), for forms that keep what was typed as text and
 * check it later. What is no clear number is returned as typed, for that check to refuse.
 */
export function plainNumber(text: string): string {
  const n = typedNumber(text);
  return typeof n === "number" ? String(n) : text;
}
