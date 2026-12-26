import { withoutKeywordLines } from "./keyword-lines.js";
import { BUILTIN_GLOSSARY } from "./listing-glossary.js";
import { translateJa } from "./rule-listing.js";

/** Words both an item's name and any other item's text can hold: sharing or missing one proves nothing. */
const GENERIC = new Set(
  ("new used unused sealed rare handmade vintage antique retro showa one of a kind the and for with from size free cm mm kg color colour " +
    "note item shop store online instagram twitter line http https www com html japan made")
    .split(" "),
);
/** English that describes any item, so it never names one: headings, places, what the dictionary itself writes ("silver"). */
const DESCRIBING = new Set([
  ...GENERIC,
  ...("condition brand material weight length width height detail details description comment about shipping price sterling plated hallmark stamp stamped marking " +
    "mexico italy france germany england spain usa america american china korea india thailand taxco tokyo kyoto osaka europe asia " +
    "pattern design style type total approx medium large small measurements unisex mens womens ladies kids").split(" "),
  ...Object.values(BUILTIN_GLOSSARY).flatMap((en) => en.toLowerCase().split(/[^a-z0-9]+/)),
]);
/** Katakana that can stand alone as a whole line about any item ("デッドストックです", "ケース、シール"). */
const PLAIN_KATAKANA = (
  "ディスク パッケージ ケース カバー ボックス ポケット ファスナー ボタン バックル ベルト ストラップ ショルダー ハンドル チェーン カートリッジ バッテリー アダプター ケーブル コード コントローラー リモコン " +
  "ステッカー シール ラベル タグ バーコード シリアル ナンバー マニュアル ブックレット スタンド プレート コンディション ダメージ メンテナンス クリーニング チェック ユーズド ジャンク デッドストック ストック " +
  "ヴィンテージ ビンテージ アンティーク レトロ プラスチック アクリル ガラス メタル レザー コットン ウール ナイロン ポリエステル シルバー ゴールド ブラック ホワイト ブラウン グレー ネイビー ブルー グリーン ピンク レッド イエロー ベージュ " +
  "カラー サイズ フリー メンズ レディース キッズ ユニセックス シンプル カジュアル フォーマル オリジナル ハンドメイド デザイン スタイル シリーズ モデル タイプ バージョン ブランド アイテム コレクション インテリア アクセサリー " +
  "グッズ プレゼント ギフト ラッピング クリックポスト レターパック ライト プラス ネコポス ゆうパック キャンセル ノークレーム ノーリターン コメント メッセージ オークション フリマ アプリ メルカリ ラクマ " +
  "ショップ ストア クーポン セール アウトレット イメージ サンプル セット オプション ワンオーナー ポリウレタン"
).split(" ").sort((a, b) => b.length - a.length);
const PLAIN = new RegExp(PLAIN_KATAKANA.join("|"), "gu");
/** Something is left of the word without the plain ones: not of "ギフトボックス", but of "ポケモンケース". */
const isName = (run: string) => run.replace(PLAIN, "").replace(/ー/gu, "").length >= 3;

/**
 * The parts of a description that say what the item is: a line or clause of nothing but nouns
 * ("SEKIRO ps4", "ポケモンカードのセットです"). A sentence that tells something about it
 * ("リサイクルショップで購入しました") holds many words that no list of plain ones could cover,
 * and a labelled line ("発送: ネコポス") says what its label says.
 */
function namingParts(description: string): string {
  return description
    .split(/[。\n、,!?;|]+/u)
    .map((part) => part.replace(/^[\s■□●○◆◇★☆・※*#>-]+/u, "").replace(/^(?:商品名?|品名|タイトル|作品名?)\s*:/u, "").trim())
    .map((part) => part.replace(/\s*(?:です|になります|でございます)[\s!~♪]*$/u, "").trim())
    .filter((part) => part !== "" && !/^[\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Han}\s]{1,12}[:=]/u.test(part) && !/[ぁ-ん]/u.test(part.replace(/の(?=[^\sぁ-ん])/gu, "")))
    .join("\n");
}

const NOT_TEXT = /<[^>]*>|https?:\/\/\S+|\S+@\S+/giu;

interface Named {
  /** English of the known words ("リング" and "指輪" are both "ring") and Latin words as written. */
  words: Set<string>;
  /** Japanese the dictionary does not know, where names of products and makers end up. */
  unknown: string[];
}

function named(text: string): Named {
  const { words, untranslated } = translateJa(text);
  const parts = words.flatMap((w) => w.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !GENERIC.has(w));
  return { words: new Set(parts), unknown: untranslated };
}

/** Three characters in a row, or two kanji: enough to say the description speaks of the same thing. */
function sharesPart(phrase: string, text: string): boolean {
  for (let i = 0; i + 2 <= phrase.length; i++) {
    const two = phrase.slice(i, i + 2);
    if (/^\p{Script=Han}{2}$/u.test(two) && text.includes(two)) return true;
    if (i + 3 <= phrase.length && text.includes(phrase.slice(i, i + 3))) return true;
  }
  return false;
}

/**
 * Names the description gives when it seems to be about another product than the title: not one
 * word of the title is in it, and it names something of its own (title "ストリートファイター",
 * description "SEKIRO ps4"). Empty when they agree or when nothing can be told.
 *
 * A hint for the seller to look at, never a refusal: the same thing can be written two ways
 * ("Nike" and "ナイキ") that no dictionary here connects.
 */
export function otherProductNames(title: string, descriptionJa: string): string[] {
  const description = withoutKeywordLines(descriptionJa).replace(NOT_TEXT, " ").normalize("NFKC");
  const t = named(title.replace(NOT_TEXT, " "));
  const d = named(description);
  if (t.words.size === 0 && t.unknown.length === 0) return [];
  if ([...t.words].some((w) => d.words.has(w))) return [];
  if (t.unknown.some((p) => sharesPart(p, description))) return [];

  const naming = namingParts(description);
  const latin = (naming.match(/[A-Za-z][A-Za-z0-9'-]{3,}/g) ?? []).filter((w) => !DESCRIBING.has(w.toLowerCase()));
  const katakana = named(naming).unknown.flatMap((p) => p.match(/[ァ-ヴー]{4,}/gu) ?? []).filter(isName);
  return [...new Set([...latin, ...katakana])].slice(0, 3);
}

/**
 * Sure enough to keep auto-publish from listing it unseen: the title is nothing but a name, so
 * the description alone says what the item is, and it names something else. A title that says
 * what kind of thing it is ("花柄ワンピース") is not held for a maker named only in the
 * description ("ZARA Lサイズ").
 */
export function describesAnotherProduct(title: string, descriptionJa: string): boolean {
  return translateJa(title.replace(NOT_TEXT, " ")).words.length === 0 && otherProductNames(title, descriptionJa).length > 0;
}
