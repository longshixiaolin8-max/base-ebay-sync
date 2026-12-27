/**
 * Human-readable Japanese labels for every audit_log `action` value this platform actually
 * records (grepped from every recordAuditLog call site across admin-api and every worker
 * Lambda, not a guess at possible future actions). Shared between the commerce page's
 * "最近の同期" list and the full 監査ログ page.
 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  ai_listing_generated: "英語の出品文を作りました",
  ai_draft_condition_corrected: "商品の状態を直しました",
  ai_draft_item_specifics_corrected: "商品の詳細項目を直しました",
  ai_draft_price_corrected: "eBay の価格を直しました",
  ai_draft_seo_keywords_corrected: "検索キーワードを直しました",
  ai_draft_stale_regeneration_triggered: "しばらく売れていない商品の出品文を作り直しました",
  ebay_listing_publish_approved: "eBay出品を承認しました",
  ebay_listing_published: "eBayへ出品しました",
  ebay_listing_updated: "eBay出品を更新しました",
  dynamic_price_applied: "eBay の価格を変えました",
  ebay_stock_matched: "eBay の在庫を正しい数に合わせました",
  ebay_watcher_offer_sent: "興味を持っている人に値下げのオファーを送りました",
  ebay_listing_linked: "eBay に出ていた商品とつなぎました",
  ebay_inventory_location_created: "eBayの在庫拠点を作成しました",
  ebay_business_policies_created: "eBayの事業者ポリシーを作成しました",
  ebay_business_policies_selected: "eBay の送料・支払い・返品の設定を選びました",
  ebay_webhook_subscribed: "eBay Webhookを登録しました",
  sync_error_retried: "同期エラーを再試行しました",
  sync_error_resolved: "同期エラーを解決済みにしました",
  sync_job_retried: "作業をもう一度試しました",
  inventory_reconstructed: "在庫を記録に合わせて直しました",
  auto_rollback_applied: "自動ロールバックを適用しました",
  anomaly_detected_sync_paused: "異常検知により同期を一時停止しました",
  other_channel_isolated_skip: "相手のサイトが応答しないため、在庫の連絡を待っています(自動で送り直します)",
  channel_isolated_skip: "BASE または eBay との連携を止めている間だったので、見送りました",
  product_listed_base: "BASEから商品を取り込みました",
  product_purchased: "商品の購入(仕入)を記録しました",
  product_price_changed: "価格を変更しました",
  pricing_config_updated: "価格設定を更新しました",
  order_status_changed: "注文状態を更新しました",
  order_shipped_on_marketplace: "BASE か eBay の画面で発送されたので、注文を「発送済み」にしました",
  order_cancelled_on_marketplace: "BASE か eBay でキャンセルされたので、注文を「キャンセル」にしました",
  order_cost_changed: "注文の仕入れ値を変えました",
  order_profit_finalized: "利益を確定しました",
  sns_script_generated: "SNS台本を生成しました",
  sns_status_updated: "SNS状況を更新しました",
  subscription_cancel_scheduled: "契約解約を予約しました",
  oauth_connected: "外部アカウントを接続しました",
  ebay_account_switched: "eBay のつなぎ先が変わりました（出品は確認待ちに戻り、自動出品はオフです）",
  oauth_disconnected: "外部アカウントの接続を解除しました",
  tenant_settings_updated: "テナント情報を更新しました",
  pricing_defaults_updated: "価格設定のデフォルト値を更新しました",
};

const SHOP_NAME: Record<string, string> = { base: "BASE", ebay: "eBay", shopify: "Shopify" };

/** One line for an entry: the label, with the shop's name for a connection (entityId "ebay/<id>"). */
export function auditEntryText(entry: { action: string; entityId?: string | null }): string {
  const shop = SHOP_NAME[entry.entityId?.split("/")[0] ?? ""];
  if (entry.action === "oauth_connected" && shop) return `${shop} をつなぎました`;
  return AUDIT_ACTION_LABEL[entry.action] ?? entry.action;
}
