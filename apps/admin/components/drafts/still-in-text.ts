/** A corrected value the English title or description still names. */
export function stillInTextJa(values: readonly string[]): string {
  return `英語のタイトルか説明に、直す前の「${values.join("」「")}」がまだ残っています。文を確かめてください。`;
}
