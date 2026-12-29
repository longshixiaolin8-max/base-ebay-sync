/**
 * What was done, in the seller's words, for every audit_log `action` a shop can see
 * (audit-action-copy.test.ts finds one that is missing here).
 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  // 出品文と確認
  ai_listing_generated: "英語の出品文を作りました",
  ai_draft_condition_corrected: "商品の状態を直しました",
  ai_draft_item_specifics_corrected: "商品の詳細項目を直しました",
  ai_draft_price_corrected: "eBay の価格を直しました",
  ai_draft_seo_keywords_corrected: "検索キーワードを直しました",
  ai_draft_stale_regeneration_triggered: "日本語の内容が変わったので、出品文を作り直しました",
  ai_translation_rejected: "AI の英訳に間違いがあったので、使いませんでした",
  listing_held_for_review: "足りない情報があるので、出品を待っています",
  listing_hold_retry_requested: "もう一度判定しました",
  merchant_aspects_updated: "eBay に要る項目に答えました",
  listing_photo_draft_made: "写真から下書きを作りました",
  listing_template_saved: "定型文を保存しました",
  listing_template_deleted: "定型文を消しました",
  listing_layout_saved: "説明文の並べ方を保存しました",
  listing_layout_deleted: "説明文の並べ方を元に戻しました",
  // eBay
  ebay_listing_publish_approved: "eBay への出品を承認しました",
  ebay_listing_publish_scheduled: "eBay に出す日時を予約しました",
  ebay_listing_schedule_canceled: "eBay に出す予約を取り消しました",
  ebay_scheduled_publish_held: "予約の時刻に出せない理由があったので、確認待ちに戻しました",
  ebay_listing_published: "eBay に出品しました",
  ebay_listing_updated: "eBay の出品を新しくしました",
  ebay_auto_publish_held: "自動では出さず、確認待ちにしました",
  ebay_publish_held_changed_after_approval: "承認のあとに内容が変わったので、出品を止めて確認待ちに戻しました",
  ebay_publish_price_held: "利益が出るか分からないので、出品を止めました",
  ebay_update_held_linked_listing: "つないだ eBay の出品は、自動では書きかえませんでした",
  ebay_listing_found_ended: "eBay で終わっていた出品を見つけました",
  ebay_listing_linked: "eBay に出ていた商品とつなぎました",
  ebay_stock_matched: "eBay の在庫を正しい数に合わせました",
  ebay_watcher_offer_sent: "興味を持っている人に値下げのオファーを送りました",
  ebay_inventory_location_created: "eBay の発送元の住所を登録しました",
  ebay_business_policies_created: "eBay の送料・支払い・返品の設定を作りました",
  ebay_business_policies_selected: "eBay の送料・支払い・返品の設定を選びました",
  ebay_webhook_subscribed: "eBay からの知らせを受け取るようにしました",
  ebay_platform_notification_subscribed: "eBay で売れた知らせを受け取るようにしました",
  ebay_account_deletion_purge: "eBay のアカウントが無くなったので、つながりの情報を消しました",
  auto_rollback_applied: "eBay に反映できなかったので、出品を前の内容に戻しました",
  anomaly_detected_sync_paused: "価格か在庫が急に大きく変わったので、eBay への反映を止めました",
  // 価格と利益
  dynamic_price_applied: "eBay の価格を変えました",
  price_raised_to_profit_floor: "利益が出るように、eBay の価格を上げました",
  prices_auto_changed: "eBay の価格を自動で変えました",
  listing_paused_for_loss: "赤字になるので、eBay で売るのを止めました",
  listing_unpaused_profit_restored: "利益が出るようになったので、eBay でまた売り始めました",
  listing_unpaused_setting_off: "赤字のときに止める設定がオフになったので、eBay でまた売り始めました",
  product_price_changed: "価格を変えました",
  pricing_config_updated: "この商品の送料と利益の設定を変えました",
  pricing_defaults_updated: "送料と利益のふだんの設定を変えました",
  profit_policy_updated: "手数料と利益の設定を変えました",
  profit_policy_cleared: "手数料と利益の設定を消しました",
  auto_publish_policy_updated: "自動出品の設定を変えました",
  // 商品と在庫
  product_listed_base: "BASE から商品を取り込みました",
  product_listed_from_app: "この画面から商品を出品しました",
  product_cross_listed: "BASE にも出しました",
  product_edited: "商品を直しました",
  product_photos_reordered: "写真の並びを変えました",
  product_photo_added: "写真を足しました",
  product_photos_moved_off_ebay_sandbox: "写真を置き直しました",
  product_stock_edited: "在庫の数を変えました",
  product_change_restored: "商品を前の内容に戻しました",
  product_edit_retried: "商品の直しをもう一度送りました",
  product_purchased: "仕入れを記録しました",
  product_archived: "商品をアーカイブしました",
  product_unarchived: "アーカイブした商品を元に戻しました",
  product_unimported: "商品の取り込みを外しました",
  product_candidate_pinned: "取り込む商品に選びました",
  product_candidate_unpinned: "取り込む商品からはずしました",
  product_selection_mode_changed: "取り込む商品の選び方を変えました",
  inventory_reconstructed: "在庫を記録に合わせて直しました",
  inventory_zeroed_due_to_sale: "売り切れたので、もう片方のサイトの在庫を0にしました",
  inventory_immediate_sync_after_sale: "売れたので、もう片方のサイトの在庫を合わせました",
  other_channel_isolated_skip: "相手のサイトにつながらないため、在庫の連絡を待っています(自動で送り直します)",
  channel_isolated_skip: "BASE または eBay につながらないため、連携を休んでいます(自動でまた試します)",
  channel_isolation_cleared: "止めていた BASE または eBay との連携を、また始めました",
  // 注文
  order_status_changed: "注文の状態を変えました",
  order_tracking_changed: "追跡番号を直しました",
  order_shipped_on_marketplace: "BASE か eBay の画面で発送されたので、注文を「発送済み」にしました",
  order_cancelled_on_marketplace: "BASE か eBay でキャンセルされたので、注文を「キャンセル」にしました",
  order_refunded_on_marketplace: "eBay で返金されたので、注文の利益から引きました",
  order_restock_declined: "キャンセルや返品の分を、在庫に戻さないと決めました",
  order_restocked: "キャンセルや返品の分を、在庫に戻しました",
  order_cost_changed: "注文の仕入れ値を変えました",
  order_profit_finalized: "利益を確定しました",
  // うまくいかなかった作業
  sync_error_retried: "うまくいかなかった作業をもう一度試しました",
  sync_error_resolved: "うまくいかなかった作業を解決済みにしました",
  sync_job_retried: "作業をもう一度試しました",
  // つながりとお店
  oauth_connected: "外部アカウントを接続しました",
  oauth_disconnected: "外部アカウントの接続を解除しました",
  ebay_account_switched: "eBay のつなぎ先が変わりました（出品は確認待ちに戻り、自動出品はオフです）",
  tenant_settings_updated: "お店の情報を変えました",
  plan_change_requested: "プランの変更を申し込みました",
  subscription_cancel_scheduled: "解約を予約しました",
  terms_accepted: "利用規約に同意しました",
  listing_delisted_offboarding: "解約にともなって、出品を下げました",
  tenant_marketplace_offboarded: "解約の片づけが終わりました",
  sns_script_generated: "SNS の台本を作りました",
  sns_status_updated: "SNS に出したかどうかを変えました",
  shopify_listing_publish_approved: "Shopify への出品を承認しました",
  shopify_listing_published: "Shopify に出品しました",
  shopify_listing_updated: "Shopify の出品を新しくしました",
};

const SHOP_NAME: Record<string, string> = { base: "BASE", ebay: "eBay", shopify: "Shopify" };

/** One line for an entry: the label, with the shop's name for a connection (entityId "ebay/<id>"). */
export function auditEntryText(entry: { action: string; entityId?: string | null }): string {
  const shop = SHOP_NAME[entry.entityId?.split("/")[0] ?? ""];
  if (entry.action === "oauth_connected" && shop) return `${shop} をつなぎました`;
  if (entry.action === "oauth_disconnected" && shop) return `${shop} との接続を解除しました`;
  return AUDIT_ACTION_LABEL[entry.action] ?? "そのほかの操作";
}

/** Who did it: a person by their address, the service as 自動. The operator's own address is not the shop's business. */
export function auditActorText(actor: string): string {
  if (actor.startsWith("operator:")) return "サービスの運営";
  if (actor.startsWith("signup:")) return actor.slice("signup:".length);
  if (actor.startsWith("system:")) return "自動";
  return actor.includes("@") ? actor : "不明";
}
