import { withoutKeywordLines } from "./keyword-lines.js";

/**
 * What the seller's Japanese discloses about the item's state and what comes with it, in
 * English. The description a buyer reads otherwise carries it only in the Japanese quoted at
 * the end, and an untold flaw is what gets an item sent back. Only statements the lists below
 * read for certain; anything else stays in the quoted Japanese. Nothing is inferred.
 */
const STATEMENTS: readonly [RegExp, string][] = [
  [/動作[^。\n]{0,20}(?:未確認|確認(?:は|が)?(?:して(?:い|おり)?(?:ない|ません)|でき(?:て(?:い|おり)?)?(?:ない|ません)))/u, "Operation has not been tested."],
  [/動作(?:は)?確認(?:は)?済み?(?!み|で(?:は|も)?(?:な|あり)|じゃ|の場合)/u, "Tested and working."],
  [/(?:ディスク|盤面|裏面)[^。\n]{0,10}(?:傷|キズ|状態)[^。\n]{0,4}未確認/u, "The disc surface has not been checked for scratches."],
  [/(?:特典|シリアル|プロダクト|ダウンロード|DLC)[^。\n]{0,10}コード[^。\n]*(?:期限[^。\n]*(?:過ぎて|切れ(?!て(?:い|お)?(?:ない|りません|ません)|で(?:は|も)?(?:な|あり)|前))|使用済み?(?!み|で(?:は|も)?(?:な|あり)))/u, "The included code can no longer be used (expired or already redeemed)."],
  [/(?<![ァ-ヴー一-龠])(?:元|外|化粧|専用)?箱(?:は|が)?(?:なし|無し|ありません|ございません|欠品|付きません|付属しません)/u, "No box."],
  [/(?:取扱)?説明書(?:は|が)?(?:なし|無し|ありません|ございません|欠品|付きません|付属しません)/u, "No manual."],
  [/付属品(?:は|が)?(?:なし|無し|ありません|ございません)/u, "No accessories included."],
  [/付属品は?(?:写真|画像)(?:に(?:ある|写っている))?(?:の)?(?:もの)?(?:が|で)?(?:全て|すべて)/u, "Everything included is shown in the photos."],
  [/電池(?:は|が)?切れ(?!の(?:場合|際|時)|たら|ても|で(?:は|も)?(?:な|あり)|て(?:い|お)?(?:ない|りません|ません))/u, "The battery is dead."],
];

const FLAWS: readonly [string, string][] = [
  ["(?:小|擦り|すり|引っ掻き)?(?:傷|キズ|きず)", "scratches"],
  ["(?:薄)?(?:汚れ|よごれ)", "dirt marks"],
  ["(?:シミ|しみ|染み)", "stains"],
  ["(?:擦れ|スレ|すれ)", "rubbing wear"],
  ["(?:破れ|やぶれ)", "tears"],
  ["(?<!ピアス|ボタン|ベルト|通し|の紐)(?:小)?穴", "holes"],
  ["(?:ほつれ|ホツレ)", "fraying"],
  ["(?:欠け|カケ)", "chips"],
  ["(?:割れ|ひび|ヒビ)", "cracks"],
  ["(?:サビ|錆|さび)", "rust"],
  ["(?:色あせ|色褪せ|退色)", "fading"],
  ["変色", "discoloration"],
  ["(?:へこみ|凹み|ヘコミ)", "dents"],
  ["(?:毛玉|毛羽立ち)", "pilling"],
];
const FLAW = `(?:${FLAWS.map(([ja]) => ja).join("|")})`;
/** "傷や汚れがあります", "シミあり": said to be there. Not "ありません", nor "傷がありましたら". */
const HAS_FLAWS = new RegExp(
  `((?:${FLAW}(?:や|、|,|・|と|/|\\s)*)+)(?:等|など)?(?:が|は|も)?\\s*(?:少し|少々|わずかに|若干|多少|一部|数か所|数箇所|数カ所)?\\s*(?:あり(?!ませ|ましたら|まし(?:た|て)場合|ますか)|有り|ございます(?!か)|見られます|見受けられます)`,
  "gu",
);

/** English sentences for what the seller disclosed, in a fixed order; empty when nothing is read for certain. */
export function sellerDisclosures(titleJa: string, descriptionJa: string): string[] {
  const text = `${titleJa}\n${withoutKeywordLines(descriptionJa)}`.normalize("NFKC");
  const out = STATEMENTS.filter(([ja]) => ja.test(text)).map(([, en]) => en);
  const flaws = new Set<string>();
  for (const [, list] of text.matchAll(HAS_FLAWS)) for (const [ja, en] of FLAWS) if (new RegExp(ja, "u").test(list!)) flaws.add(en);
  if (flaws.size > 0) out.push(`The item has some ${[...flaws].join(", ")}.`);
  // Both said (one part tested, another not): the caution is the one a buyer must see.
  return out.includes("Operation has not been tested.") ? out.filter((s) => s !== "Tested and working.") : out;
}

/** An AI-written description with the seller's disclosures it could have left out. */
export function withDisclosures(html: string, disclosures: readonly string[]): string {
  const missing = disclosures.filter((d) => !html.includes(d));
  if (missing.length === 0) return html;
  const line = `Seller's notes: ${missing.join(" ")}`;
  return html.includes("</ul>") ? html.replace("</ul>", () => `<li>${line}</li></ul>`) : `${html}<p>${line}</p>`;
}
