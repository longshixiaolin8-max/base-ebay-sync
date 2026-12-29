import { loginRefused, quotaErrorKind } from "@ai-ec/core";

const RECONNECT = "BASE との接続が切れています。「同期の状況」で BASE の「再接続」を押してください。";

/** BASE's own reason in a refusal (error_description), which it writes for shop owners. */
function saidByBase(body: string): string | null {
  try {
    const { error_description: said } = JSON.parse(body) as { error_description?: unknown };
    return typeof said === "string" && said ? said.slice(0, 200).replace(/。$/, "") : null;
  } catch {
    return null;
  }
}

/**
 * Why something sent to BASE did not go through, in words for the shop: never BASE's raw
 * answer. BASE answers 400 to everything, a lost login and a spent limit too
 * (docs.thebase.in/api), so the status alone does not tell. `refused` words an entry BASE does
 * not take; the default repeats BASE's own reason.
 */
export function baseRefusal(err: unknown, refused: (said: string | null, status: string) => string = (said, status) => (said ? `${said}。` : `BASE が受け付けませんでした(${status})。`)): string {
  const msg = err instanceof Error ? err.message : String(err);
  const [, status, body] = /^BASE API error (\d{3}): ([\s\S]*)$/.exec(msg) ?? [];
  if (!status) {
    if (/[ぁ-んァ-ヴ一-龠]/.test(msg)) return msg.slice(0, 300);
    console.error("no answer from BASE:", msg.slice(0, 300)); // not shown to the shop, so kept here
    return "BASE から答えが届きませんでした。少し待ってから、もう一度お試しください。";
  }
  if (loginRefused(msg) || status === "403") return RECONNECT;
  const spent = quotaErrorKind(msg);
  if (spent) return `BASE に送れる${spent === "hour" ? "1時間" : "1日"}の回数を使い切りました。${spent === "hour" ? "次の「0分」を過ぎて" : "あした"}から、もう一度お試しください。`;
  if (status === "429") return "BASE への送信が多すぎるため止まりました。少し待ってから、もう一度お試しください。";
  if (status.startsWith("5")) return "BASE が一時的に応答しませんでした。少し待ってから、もう一度お試しください。";
  return refused(saidByBase(body!), status);
}
