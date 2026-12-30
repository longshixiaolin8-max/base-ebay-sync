import type { ChannelSyncState } from "@ai-ec/core";
import type { BadgeTone } from "@/components/ui/Badge";

/** Whether the site no longer takes the shop's login: only connecting again helps (AUTH_FAILURE_REASON in @ai-ec/db). */
export function loginLost(c: { state?: string | null; reasons?: string[] } | null | undefined): boolean {
  return c?.state === "ISOLATED" && Boolean(c.reasons?.some((r) => r.includes("an authentication failure was recorded")));
}

export const LOGIN_LOST_LABEL = "つなぎ直しが必要";

/**
 * How a site is doing, for the seller (decision 157). The server's `reasons` are English notes
 * for whoever reads the logs, and `expiresAt` is the hourly pass this service renews by itself:
 * shown as they were, a healthy connection read "期限切れ".
 */
export function connectionText(
  site: string,
  c: { connected: boolean; state: ChannelSyncState; reasons?: string[] },
): { label: string; tone: BadgeTone; text: string } {
  if (!c.connected) return { label: "未接続", tone: "neutral", text: `まだつながっていません。「接続する」を押すと、${site} の画面で許可できます。` };
  switch (c.state) {
    case "HEALTHY":
      return { label: "正常", tone: "ok", text: "問題ありません。" };
    case "ISOLATED":
      return loginLost(c)
        ? { label: LOGIN_LOST_LABEL, tone: "error", text: `${site} の許可が切れています。「再接続」を押してください。` }
        : { label: "休止中", tone: "warn", text: `${site} が混み合っているか止まっているため、やりとりを少し休んでいます。自動で再開します。` };
    case "RECOVERING":
      return { label: "再開したところ", tone: "warn", text: "さきほどまで休んでいましたが、再開しました。このままお待ちください。" };
    case "RECONCILING":
      return { label: "在庫にずれ", tone: "warn", text: "在庫の数にずれが見つかりました。「同期エラー」で確かめてください。" };
    case "DEGRADED":
      return { label: "不安定", tone: "warn", text: "うまくいかないことが増えています。「同期エラー」で確かめてください。" };
  }
}

/**
 * What disconnecting does, before the seller confirms. `onEbay`: products on eBay that are left
 * without this site; null when the number is not known.
 */
export function disconnectWarning(channel: "base" | "ebay" | "shopify", onEbay: number | null): string[] {
  const again = "あとで同じところにつなぎ直せば、続きから使えます。";
  if (channel === "shopify") return ["商品と注文のやりとりが止まります。", again];
  const number = onEbay === null ? "eBay に出品中の商品があれば、そのまま売られ続けます。" : `eBay に出品中の${onEbay}件は、そのまま売られ続けます。`;
  if (channel === "base") {
    return [
      "BASE の商品・在庫・注文を読めなくなります。",
      ...(onEbay === 0 ? [] : [`${number}BASE で売れても eBay の在庫は減らないので、同じ商品が2回売れることがあります。`]),
      again,
    ];
  }
  return [
    "eBay への出品と、eBay の注文の読み込みが止まります。",
    ...(onEbay === 0 ? [] : [`${number}売れても BASE の在庫は減りません。止めたい商品は、解除の前に eBay の出品を終えてください。`]),
    again,
  ];
}
