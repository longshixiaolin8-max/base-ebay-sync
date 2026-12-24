/** What the sidebar and 販売状況 call each connection state: plain words, never the raw code. */
export type ChannelStateCode = "HEALTHY" | "DEGRADED" | "ISOLATED" | "RECOVERING" | "RECONCILING";

const TEXT: Record<ChannelStateCode, string> = {
  HEALTHY: "接続済み",
  DEGRADED: "最近エラーあり",
  ISOLATED: "停止中",
  RECOVERING: "回復中",
  RECONCILING: "在庫を確認中",
};

export function channelStateText(state: ChannelStateCode | undefined): string {
  return state ? TEXT[state] : "確認中...";
}
