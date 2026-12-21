/** A 〔…〕 left for the seller in a proposed text (the server refuses to save one). */
const BLANK = /〔[^〕]{0,30}〕/u;

/** Shown under a box while a 〔…〕 is still in it, before the seller presses 保存. */
export function blankHint(text: string): string | null {
  if (!BLANK.test(text)) return null;
  return "〔 〕の部分は、あなたのお店に合わせて書き換える場所です。中の言葉と〔 〕の記号を、実際の内容に置き換えてください(例: 〔handling days〕→ 3、〔shipping method〕→ Japan Post EMS、〔発送方法〕→ ゆうパケット)。";
}
