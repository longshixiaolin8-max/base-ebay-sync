# Zero-Cost Autonomous Commerce OS: プロジェクト状態

最終更新: 2026-12-08。このファイルが V6.0 指令(固定インフラ費0円の商用 Commerce OS)の進捗の正本です。
各作業の完了時に更新します。

## Goal

既存の BASE × eBay(× Shopify)連携 SaaS を、固定インフラ費0円・商用利用可能な無料インフラだけで動かす。
既存の Stripe 料金と既存の開発成果は維持する。

## Current State(2026-12-08)

| 領域 | 状態 |
|---|---|
| 本番 | Vercel(Hobby、`base-ebay-sync-kjo2`)+ Supabase Free(Postgres・Auth・pg_cron)+ Resend + Gemini + Stripe(live) |
| AWS | ソースコードから AWS SDK と CDK への依存はなくなった。CloudFront 用ヘッダ検査は `CLOUDFRONT_SHARED_SECRET` 未設定なら素通しで、本番は未設定 |
| 料金 | Pricing Registry(`packages/core/src/pricing-registry.ts`)が正本。Standard ¥2,980・Pro ¥7,980(税込) |
| 商品上限 | Standard 500 件、Pro 1,000 件(同時管理数)。売り切れ商品のアーカイブで枠を再利用できる |
| 無料体験 | カード不要の30日。終了後は請求画面以外を停止する(PR #66) |
| 契約 | Stripe live のサブスクリプションは 0 件(2026-12-08 確認)。テナントは1件で、運営者本人が無料体験中 |
| 外部連携 | BASE・eBay・Shopify の OAuth 用キーが本番に未設定。接続カードには「準備中」と表示される |

## Decisions

1. **料金の正本は Pricing Registry。**
   上限(`PLAN_LIMITS`)、UI のプラン名と選択肢、signup のプラン検証は、すべてここから派生する。
   Stripe の Price を変更するわけではないので、Stripe と食い違った場合は検出して知らせる。
   - 検出1: テストが Stripe の確認値を固定している。
   - 検出2: `/public/pricing` 実行時に `pricingConfigMismatches` がログを出す。
2. **旧 ¥7,000 プラン(`price_1UOYea…`)には触らない。**
   削除・アーカイブ・移行・価格変更はしない。新規受付の対象外として登録だけしておく。
   どの権限を与えるかは未決(Open Questions)。それまでは既存の「不明な Price は Standard 扱い」のまま。
3. **商品上限は「同時管理数」で数える。**
   1つの商品マスターは、何チャネルに出品していても1件。
   アーカイブ済みの商品は、在庫が0のときだけ数えない。
   在庫が残る商品はアーカイブを拒否し、アーカイブ後に在庫が戻った商品は自動的に再び数える。
   これで、販売中の商品を隠して上限を逃れることはできない。
4. **数え方と追加を競合させない。**
   上限チェックと追加・アーカイブ解除は、テナント単位のアドバイザリーロックで直列化する(既存の product-fetch と同じロック)。
5. **ダウングレードしても何も削除しない。**
   上限を超えている間は新規取り込みだけを止め、既存商品の在庫同期は続ける(既存の挙動)。
6. **eBay 同期の月間上限を引き上げた。**
   Standard は 300 から 2,500、Pro は 3,000 から 5,000。
   1日50件の登録と20件の変更が31日続いても足りる値にした。暫定値で、実測後に見直す。
7. **アーキテクチャ移行は段階的に進める(提案。承認待ち)。**
   - 3a: 計算部分を Vercel から Cloudflare Workers に移す(OpenNext)。DB は Supabase Postgres のまま。
   - 3b: D1 への移行は、SQL の書き換えコストと容量を実測してから判断する。
   - 理由: 現行 DB は Postgres 固有の機能に依存している。具体的にはアドバイザリーロック、`FOR UPDATE SKIP LOCKED`、jsonb、timestamptz。D1(SQLite)への移行は、ほぼ全クエリの書き換えになる。

## Pricing Registry

`packages/core/src/pricing-registry.ts`(Stripe live 値は 2026-12-08 に読み取りで確認)

| プラン | 月額(税込) | Stripe Price | Product | 同時管理商品 | 新規受付 |
|---|---|---|---|---|---|
| Standard | ¥2,980 | price_1UkHp5B2xz6AKQNbFRDo4vGY | prod_VlpTUD4UgGEP8B | 500 | ○ |
| Pro | ¥7,980 | price_1UkHp7B2xz6AKQNbhHaWHt2o | prod_VlpTUD4UgGEP8B | 1,000 | ○ |
| 旧プラン | ¥7,000(税設定なし) | price_1UOYeaB2xz6AKQNb4VqK6KnD | prod_VPNPZ8JUzdYfkC | 未決 | × |

## Entitlement Policy

- サーバー側で上限を強制する: 新規商品の取り込み(product-fetch)と、アーカイブ解除(admin-api)。
- 利用者には上限の 80%・90%・100% で通知する(請求・設定 › プラン)。100% のときは、取り込まれない理由と解決策を表示する。
- アーカイブ: `POST /admin/products/{id}/archive`。在庫が残っていれば 409 `product_still_for_sale` を返す。
- アーカイブ解除: `POST /admin/products/{id}/unarchive`。枠がなければ 409 `product_quota_exceeded` を返す。
- どちらの操作も監査ログに残す。

## Capacity Model / Cost Budget

`docs/commerce-os/CAPACITY.md` を参照。**モデル推定値で、実測ではない。**

| 項目 | 値 |
|---|---|
| 固定インフラ費 | 0円(全サービスを無料枠で利用) |
| 変動費 | Stripe 決済手数料のみ(売上に連動) |
| 最低達成条件(Standard 1 + Pro 1) | MRR ¥10,960、無料枠使用率 25% 未満(推定) |

## Architecture: AWS・Vercel 依存の監査(2026-12-08)

| 依存先 | 現状 | 0円・商用での問題 | 移行先の候補 |
|---|---|---|---|
| Vercel Hobby(Next.js・Route Handlers・関数) | 本番 | Hobby は非商用の個人利用に限られる(Vercel 公式の利用規定。この環境から再確認できず要確認)。ランタイムログも1時間しか残らない | Cloudflare Workers + Static Assets(OpenNext) |
| Vercel 環境変数 | 本番の機密情報 | 上と同じ | Workers Secrets |
| AWS SDK・CDK | なし(コードから除去済み) | なし | なし |
| CloudFront ヘッダ検査 | 9ハンドラーに残る。未設定なら素通し | なし(死蔵コード) | 移行時に削除を検討 |
| Supabase Free | DB・Auth・pg_cron | 容量 500MB。無操作が続くと一時停止される規定がある(要確認) | 当面は維持。D1 は 3b で判断 |
| Resend | メール | 無料枠の商用条件を要確認 | 維持 |
| Gemini(AI_PROVIDER 既定) | AI 生成 | 無料枠の商用・データ利用条件を要確認。有料 API への依存は禁止 | ルールベース・辞書・キャッシュとの併用。AI がなくても同期は動く |

## Security Risks

- チャットに貼られた Stripe の `sk_live` キーは、まだ作り直していない(運営者の対応待ち)。不要な `rk_live` キーも削除待ち。
- 公開済みの Issue #25(SEC-P0)と #24(P0 launch gates)は未解決。

## Test Evidence(2026-12-08、このブランチ)

| 検証 | 結果 |
|---|---|
| `pnpm -r test` | 全パッケージ成功(core 125、db 190、admin-api 233、admin 31 ほか) |
| `pnpm -r typecheck` | エラーなし |
| `next lint` | エラーなし |
| `next build` | 成功 |

未実施: 負荷試験、障害試験、E2E、Cloudflare 実機検証。

## Open Questions(運営者の判断が必要)

1. 旧 ¥7,000 プランの契約者に、どのプランの権限を与えるか(現在の契約者は0人)。
2. アーキテクチャ移行: 3a(Workers + Supabase 維持)で進めてよいか。D1 への全面移行を優先するか。
3. 無料枠の公式値: Workers、D1、Queues、Hyperdrive、Vercel Hobby の商用規定、Supabase Free。
   この環境のネットワーク許可に `developers.cloudflare.com`、`vercel.com`、`supabase.com` が含まれておらず、公式ページを取得できなかった。
4. Standard の AI 生成上限(月100回)は、1日50件の登録と両立しない。上限を超えた商品は AI 下書きが作られない。
   上限を引き上げるか、上限超過分はルールベースの下書きにするか。
5. 画像: BASE・eBay への公式 API による直接アップロードで、自前ストレージを0にできるか(API 仕様の確認が必要)。

## Next Actions

1. Open Question 2 の承認後、Cloudflare Workers への計算部分の移行(OpenNext)をプレビュー環境で検証する。
2. 1メッセージへの作業の詰め込み(容量モデルで約3倍の効果)を、Postgres の jobs テーブル実装で導入する。
3. Capacity Governor: 日次の使用量を記録し、NORMAL から SAFE_STOP までのモードを切り替える。
4. 管理者ダッシュボード: MRR・契約数・推定使用率、容量シミュレーター。
5. 負荷試験を実施し、容量モデルの係数を実測値に置き換える。
