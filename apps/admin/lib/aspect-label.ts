/** eBay's item specifics are named in English. The Japanese meaning is only shown beside the
 *  name; what is sent to eBay stays eBay's own word. Unknown names are shown as they are. */
const ASPECT_JA: Record<string, string> = {
  Age: "年代",
  "Base Metal": "土台の金属",
  "Bracelet Length": "ブレスレットの長さ",
  Brand: "ブランド",
  Character: "キャラクター",
  Closure: "留め具",
  Color: "色",
  "Country of Origin": "原産国",
  "Country/Region of Manufacture": "製造国",
  Department: "対象（メンズ・レディースなど）",
  Features: "特徴",
  "Game Name": "ゲーム名",
  Genre: "ジャンル",
  Handmade: "手作りかどうか",
  "Item Height": "高さ",
  "Item Length": "長さ",
  "Item Width": "幅",
  Length: "長さ",
  "Main Stone": "メインの石",
  "Main Stone Color": "メインの石の色",
  Material: "素材",
  Metal: "金属の種類",
  "Metal Purity": "金属の純度",
  Model: "型番・モデル",
  "Outer Shell Material": "表地の素材",
  Pattern: "柄",
  Platform: "ゲーム機の種類",
  "Production Technique": "作り方",
  Publisher: "発売元",
  "Region Code": "地域コード",
  "Ring Size": "指輪のサイズ",
  Shape: "形",
  "Shoe Width": "靴の幅",
  Signed: "サインの有無",
  Size: "サイズ",
  "Size Type": "サイズの区分",
  "Sleeve Length": "袖の長さ",
  Style: "スタイル",
  Theme: "テーマ",
  "Time Period Manufactured": "作られた時代",
  Type: "種類",
  "Upper Material": "靴の表の素材",
  Vintage: "ヴィンテージかどうか",
  Weight: "重さ",
};

export function aspectLabel(name: string): string {
  const ja = ASPECT_JA[name];
  return ja ? `${ja} ${name}` : name;
}

/** For a sentence: the Japanese meaning alone when there is one. */
export function aspectWord(name: string): string {
  return ASPECT_JA[name] ?? name;
}
