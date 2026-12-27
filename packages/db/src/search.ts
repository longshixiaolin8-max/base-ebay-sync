import { searchWords } from "@ai-ec/core";
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

const between = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String.fromCharCode(from + i)).join("");
const HIRAGANA = between(0x3041, 0x3096);
const KATAKANA = between(0x30a1, 0x30f6);

/** foldForSearch of packages/core/src/search-text.ts, in the database. */
const folded = (column: SQLWrapper) => sql`translate(lower(normalize(${column}, NFKC)), ${HIRAGANA}, ${KATAKANA})`;

/**
 * The rows in which every word typed is found in one of the columns, or nothing to add when
 * nothing was typed. strpos, not LIKE: a % or _ in a product's name is only that.
 */
export function searchCondition(columns: SQLWrapper[], typed: string | undefined): SQL | undefined {
  const words = searchWords(typed);
  if (words.length === 0) return undefined;
  const found = (word: string) => sql`(${sql.join(columns.map((c) => sql`strpos(${folded(c)}, ${word}) > 0`), sql` OR `)})`;
  return sql`(${sql.join(words.map(found), sql` AND `)})`;
}
