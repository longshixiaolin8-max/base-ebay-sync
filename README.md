# base-ebay-sync — AI EC運営プラットフォーム

BASEに登録した商品を、中央「商品マスター/在庫マスター」(Supabase Postgres)を経由してeBay・Shopifyへ自動出品し、価格・在庫・売却を双方向に同期するプラットフォーム。**各チャネルは互いに直接通信しない** — 全チャネルは常にこのマスターを介して同期される。Vercel + Supabaseの無料枠で運用できる構成に移行済み(旧AWS構成からの移行過程は`docs/vercel-*.md`参照)。

```text
                 Product Master / Inventory Master (Supabase)
                              │
                ┌─────────────┼─────────────┐
                ↓              ↓              ↓
              BASE            eBay          Shopify
     (ChannelAdapter実装) (ChannelAdapter実装) (ChannelAdapter実装)
```

Shopifyは本格的な3つ目の実チャネル(`IMPLEMENTED_CHANNELS`に実在)— AI生成済み英文ドラフトの承認・出品(`POST /admin/products/{id}/approve-shopify-listing`)、在庫の双方向反映(BASE/eBayどちらで売れてもShopify側も自動減算、その逆も)まで実装済み。既知の制約(Shopify側で直接売れた分はまだポーリング検知しない「プッシュ専用」である点など)は`packages/adapters/shopify/README.md`参照。

将来さらにチャネルを追加する場合、候補は思いつきではなく実在の競合サービス(ネクストエンジン/CROSS MALL/GoQSystemなどのEC一元管理ツール)が実際に対応しているモールに絞ってある: Amazon・楽天市場・Yahoo!ショッピング(国内「御三家」、上記3ツール共通の標準対応)。アダプタ自体は `ChannelAdapter` interface (`packages/core/src/adapter.ts`) を実装するだけでよい設計。接続管理まわり(OAuth接続/切断ルート・管理画面の接続カード・ワーカーのアダプタ生成・売却時の他チャネル反映)は`docs/adding-a-channel.md`の手順に沿えば自動的に拡張される(Shopify自身がこの仕組みの実証)が、Vercelの環境変数(`{CHANNEL}_APP_CREDENTIALS`)と各チャネル固有のOAuth・承認ルートは依然として手作業での対応が必要 — 詳細と実装手順は`docs/adding-a-channel.md`を参照。

## 現在の完成度

コード基盤・単体テスト・Vercelビルドまで完了。**実Vercel/Supabaseアカウントへのデプロイ、BASE/eBay実APIとの疎通確認は未実施**(このセッションには実際のアカウント・認証情報が渡されていないため)。旧AWS構成(dev/prod両環境)は、ユーザーの意向によりコスト削減のため既に完全に削除済み — 今は何も稼働していない。

| 領域 | 状態 |
| --- | --- |
| モノレポ基盤 / 型定義 / Adapter抽象 | ✅ 完了・テスト済み |
| DBスキーマ(Drizzle / Supabase Postgres、`drizzle-orm/postgres-js`) | ✅ 完了(実Supabaseに対する疎通は未実施。jobsテーブルの並行性等は実Postgresで統合テスト済み) |
| BASE / eBay / Shopify Adapter実装 | ✅ 完了・単体テスト済み(フィールド名は要・本番前に公式リファレンス突合。Shopifyは実ストアでの疎通未確認) |
| AI生成サービス + 不確実情報ガードレール(Gemini/OpenAI切替可能) | ✅ 完了・単体テスト済み |
| 同期ワーカー一式(jobsテーブル+pg_cron予定, 冪等性, 二重販売対策) | ✅ 完了(inventory-sync-workerはロジック単体テスト済み、他もハンドラ単位のテスト済み) |
| 17個のLambdaハンドラ→Next.js Route Handler移行(`apps/admin`) | ✅ 完了・`next build`で全ルート確認、実際に`next dev`で疎通確認済み |
| 認証(Supabase Auth、TOTP MFA) | ✅ 完了 |
| 管理画面(Next.js) | ✅ 完了・`next build`成功 |
| CI (lint/typecheck/build/test、Postgresサービスコンテナ) | ✅ 完了 |
| Supabase pg_cronでのジョブ/スケジュール起動設定 | ❌ 未実施(`docs/vercel-cron-setup.md`参照、実アカウントが必要) |
| 実Vercel/Supabaseデプロイ・実BASE/eBay疎通 | ❌ 未実施(実アカウント待ち) |

## P0タスク(次にやること)

1. **Vercel/Supabaseアカウントを作成**し、`docs/vercel-env-vars.md`の環境変数を設定して初回デプロイ。
2. `POST /api/ops/db-migrate`を実行してSupabase側にスキーマを適用(`docs/vercel-cron-setup.md`)。
3. `docs/vercel-cron-setup.md`の手順でSupabase pg_cron + pg_netを設定し、旧EventBridge/SQS相当のジョブ/スケジュール系ルートを実際に起動させる。
4. **BASE/eBay/Shopify開発者アプリ登録**とフィールド名の実API突合(`packages/adapters/*/src/client.ts` のコメント参照)、および`docs/vercel-external-integrations-setup.md`の手順でOAuth redirect_uri・Stripe webhookを新URLへ登録。
5. Amazon/楽天市場/Yahoo!ショッピング Adapter実装(将来タスク、優先度は`docs/adding-a-channel.md`参照)。Amazon・楽天市場は`packages/adapters/{amazon,rakuten}`に実アカウント未接続・未検証のテンプレート実装を用意済み(`IMPLEMENTED_CHANNELS`には未登録)。Yahoo!ショッピングのみ未着手。

## アーキテクチャ

- **フロー**: BASE商品登録 → (Supabase pg_cronの定期実行)`product-fetch`が取得・商品マスターへ保存 → jobsテーブルに`ai_generate`ジョブを積んで`ai-generate-worker`を起動 → AIがeBay向けタイトル/説明/カテゴリ/Item Specifics/価格案を生成(`ai_listing_draft`テーブル) → **管理画面で人間が承認** → `ebay-sync-worker`が実際にeBayへ出品 → BASE側の変更は`product-fetch`が検知して自動的にeBay側を更新(こちらは新規出品ではなく既承認リストの反映なので自動) → どちらかで売れたら`sales-poller`が検知 →`inventory-sync-worker`が中央在庫を0にし、もう片方のチャネルにも0を反映(在庫テーブルの楽観ロックで二重販売を防止) → 失敗はjobsテーブル側のbackoff再試行→`dead`状態→管理画面の「同期エラー」から手動再試行。
- **商品公開の人間承認**: 要件の「商品公開は人間承認必須」を満たすため、AIが生成した新規eBay出品は自動公開されない。管理画面の「承認してeBayへ出品」ボタンを押すまでeBayには一切送信されない。承認後の価格/説明の更新同期は自動。
- **AIガードレール**: `packages/ai/src/guardrail.ts` が、AIの出力に対して「ソースにない事実(ブランド/素材/サイズ)をconfirmedと主張していないか」「authenticity(真贋)をconfirmedと主張していないか(常に禁止)」をコードで強制検証する。プロンプトだけに頼らない。
- **冪等性/二重販売対策**: `packages/core/src/idempotency.ts`(DB上の一意キーによるクレーム)+ `packages/db/src/inventory.ts` の`applySale`(在庫テーブルの`version`列によるCompare-And-Swap)の二重の仕組み。
- **OAuthトークン**: DBには平文保存せず、AES-256-GCMで暗号化した上で`oauth_connections.encryptedToken`列に保存(マスターキーはVercelの`ENCRYPTION_MASTER_KEY`環境変数)。

### テナントライフサイクルとscheduled worker(解約済みテナントの扱い)

`tenants.status`(`pending_payment` / `active` / `past_due` / `canceled_grace` / `canceled`)は課金状態そのものであり、「scheduled workerが何をしてよいか」とは別の軸として扱う。理由: 支払いが止まった瞬間に同期を止めると、まだ生きているeBay/BASEの出品在庫が更新されなくなり、在庫切れなのに売れ続ける(oversell)実害が起きるため。

- `packages/db/src/tenants.ts`の`tenantSyncCapabilities(status, marketplaceOffboardedAt)`が実際の権限を決める:
  - `active` → 通常同期 + 新規商品のonboarding(AI生成含む)を許可。
  - `past_due` / `canceled_grace` → **既存**の出品の在庫同期は継続(oversell防止)、新規onboardingのみ禁止。
  - `canceled` → `marketplaceOffboardedAt`が未設定の間は`past_due`と同じ(offboarding完了を待つ)。設定済みなら何もしない。
  - `pending_payment` → 何もしない(一度も課金が有効になっていない)。
- `listWorkerEligibleTenants()`(旧`listActiveTenants` — 名前が実装(全テナント返却)と一致していなかったため改名)が`product-fetch`/`sales-poller`/`inventory-diff-check`共通のテナント一覧を返す。除外されるのは`pending_payment`と、offboarding確認済みの`canceled`のみ。
- **offboarding**: 新設の`tenant-offboarding` Lambda(EventBridge、1時間毎)が`canceled_grace`/`canceled`かつ`marketplaceOffboardedAt`未設定のテナントを対象に、公開中の`channel_listings`を`ChannelAdapter.delistProduct()`で実際にmarketplaceからdelistし、`status: "delisted"`に更新する。**全リスティングのdelistが確認できてから初めて**OAuth接続(`oauth_connections`+Secrets Managerのトークン)を削除し、`tenants.marketplaceOffboardedAt`を設定する。1つでもdelistに失敗したテナントはOAuth revoke/offboarded確定を行わず、次回実行で再試行される(在庫が生きたまま放置されない設計)。

### eBay Platform Notification abuse対策(`POST /webhooks/ebay/platform-notifications`)

このエンドポイントはeBayの旧Trading API向け配信先で、X-EBAY-SIGNATURE等の署名検証手段が一切ない(REST Notification API側の`/webhooks/ebay/notifications`とは別物)。以前は「HTTP POST 1回 = eBay poll 1回」だったため、第三者が大量POSTするとeBay API呼び出し・Lambda・DB・SQSを増幅できた。

- **エンドポイント自体に秘密トークンを埋め込む**: `POST /admin/ebay/platform-notification-setup`が登録時に`signWebhookDestinationToken`(HMAC、このアプリのeBay client secret、有効期限なし)でテナントごとのトークンを発行し、`/webhooks/ebay/platform-notifications/{token}`という形でeBayに登録する。これにより(1)完全に推測可能だった静的パスがなくなり、(2)eBayの通知ペイロード自体にはテナント情報が一切ないという問題も同時に解決する(トークンからtenantIdを復元)。
- **debounce/coalescing**: `triggerCoalescedPoll`が`idempotency_keys`テーブルを純粋なrate-limitミューテックスとして再利用(`complete()`を呼ばず`tryClaim`のTTLだけを使う)し、同一tenant/channelへの通知は20秒間に1回しか実際のpollを起動しない。実際のpollは`ebayPlatformNotificationPoll` SQSキュー経由で別Lambda(`dispatchPoll`)が行うため、webhook自体のリクエストパス上では同期的なeBay API呼び出しが一切発生しない。
- **API Gateway throttling**: このルートだけ`5 req/s, burst 10`に制限(他ルートの既定は`50 req/s, burst 100`)。**`PlatformConfig.ebayPlatformNotificationThrottleEnabled`(既定`false`)で明示的に有効化する必要がある** — 本番デプロイで2回連続して失敗した実際の障害(`AWS::ApiGatewayV2::Stage` UPDATE_FAILED: `Unable to find Route by key POST /webhooks/ebay/platform-notifications/{token} within the provided RouteSettings`)の根本原因は、このルート別throttle設定がHttpApiのStageリソース(`ApiCoreStack`所有)に対する更新である一方、そのルート自体(`AWS::ApiGatewayV2::Route`)は別スタック(`ApiStack`)が作るため — `ApiCoreStack`は`ApiStack`より必ず先にデプロイされる(`LambdaStack`がAPIエンドポイントを必要とするため)ので、**このルートを初めてデプロイする回**は、Stage更新がRoute作成より先に走ってしまい、存在しないルートキーを参照して必ず失敗する。CloudFormationのスタック依存は双方向にできない(`ApiStack`は既に`ApiCoreStack`に依存している)ため、順序を逆にする回避策もない。
  - **手順**: (1) 該当環境でこのルートを初めてデプロイする回は、`enableEbayPlatformNotificationThrottle`をfalse(既定)のままデプロイ — throttleなしでRouteだけ作成される。(2) それが成功した後の**次回以降のデプロイ**で、`workflow_dispatch`の`enableEbayPlatformNotificationThrottle`入力をtrueにして再デプロイ — 今度はRouteが既に存在するのでStage更新が成功する。一度trueにして成功すれば、以降は毎回trueのままで問題ない。
- **WAF**: round 15でCloudFrontを実際の本番経路として使えるようにした(下の「WAF/CloudFrontの本番適用」参照)。デフォルトはまだ直接execute-apiのままで、切り替えは明示的な運用手順が必要。
- **既存のeBay Platform Notification購読への影響**: ルートが`{token}`必須になったため、**このデプロイ前に登録された(トークンなしの)購読はeBayからの配信が404になる**。該当テナントで`POST /admin/ebay/platform-notification-setup`を再実行し、新しいトークン付きURLで再登録すること。
- REST Notification API側(`/webhooks/ebay/notifications`、X-EBAY-SIGNATURE検証あり)も、本番化レビューで同じ`{token}`パターンを追加適用した: `POST /admin/ebay/webhook-setup`がテナントごとの署名付きトークンを埋め込んだ`.../notifications/{token}`という宛先URLを登録するようになり、`ebay-webhook`のchallenge応答・notification処理の両方がそのトークンから実テナントIDを復元する(eBayのchallenge-response仕様上、ハッシュ計算に使う`endpoint`文字列は実際に呼ばれたURLと完全一致している必要があるため、`{token}`付きの場合は`handleChallenge`もそれを含めて計算する)。トークンなし(素のパス)のルートは残してあるため、この修正より前に登録済みの1件(BOOTSTRAP_TENANT_ID宛)は無停止でそのまま動き続ける — 破壊的な切り替えではなく、新規テナント向けの追加のみ。

### 請求関連メール通知(SES)

「本番ようにしてすべて」レビューで、管理画面の通知設定タブにあった5つのトグルのうち`billingNotice`(請求関連のお知らせ)だけ、実際にメール配信されるようにした。他の4つ(`inventoryDiffAlert`/`aiDraftCompleted`/`oauthExpiryNotice`/`importantNotice`)は引き続き保存のみで配信基盤自体が未実装 — 詳細はNotificationsTab自身のUI表示(項目ごとに「配信対応済み」/「保存のみ」バッジ)を参照。

- **送信経路**: `services/lambdas/shared/src/email.ts`の`sendEmail()`(SES v2、`@aws-sdk/client-sesv2`)。`stripe-webhook`が`markTenantPastDue`/`markTenantCanceledWithGrace`の実際の状態遷移(out-of-orderガードで実際に適用された場合のみ、リプレイ/古いイベントでは送らない)を検知した後、`db.transaction()`のコミット後・かつwebhookのレスポンスとは独立に(失敗してもStripeへの200応答やイベント完了マークには一切影響しない)送信する。宛先は`getTenantContact()`(`packages/db/src/tenants.ts`)が返す`tenants.contactEmail`で、`notificationPreferences.billingNotice`がfalseか`contactEmail`が未設定なら送信自体をスキップする。
- **CDK側の配線**: `infra/lib/lambda-stack.ts`の`StripeWebhook` Lambdaに`ses:SendEmail`/`ses:SendRawEmail`のIAM権限(`arn:aws:ses:<region>:<account>:identity/*`)を付与済み。送信元アドレスは`PlatformConfig.sesFromEmail`(既定未設定)経由で`SES_FROM_EMAIL`環境変数として渡す。
- **デプロイ後に人間が行う手作業(このセッションでは完了できない)**: (1) SESコンソールで送信元アドレス、または独自ドメインを検証する(ドメイン検証はDNSレコード追加が必要 — SESがサンドボックスモードのままだと検証済みの宛先にしか送れない点にも注意。本番送信するには別途サンドボックス解除のリクエストが必要)。(2) `cdk deploy --context sesFromEmail=notifications@yourdomain.example ...`(または`deploy.yml`のworkflow_dispatch入力に追加)で`sesFromEmail`を設定して再デプロイ。この設定が入るまでは`sendEmail()`が明確なエラー(`SES_FROM_EMAIL is not configured`)を投げ、`stripe-webhook`側はそれをキャッチしてログに残すだけ(webhook自体の処理・応答には影響しない)。

### CORS・レート制限・Lambda同時実行数(本番化レビュー)

- **CORSにPATCHが漏れていたバグを修正**: `infra/lib/api-core-stack.ts`のHttpApi `corsPreflight.allowMethods`が長らくGET/POSTのみで、`apps/admin/lib/api-client.ts`の`apiPatch`(通知設定・テナント設定・価格デフォルトなど複数の設定タブが使用)は実際にPATCHメソッドで呼んでいた。ブラウザからの実デプロイ環境向けアクセスでは、これらの設定保存がすべてCORSプリフライト段階でブロックされていたはず(このセッションには実AWS疎通ができないため、これまで気づけなかった)。`allowMethods`にPATCHを追加して修正済み。
- **レート制限**: `ApiCoreStack`の全ルート共通デフォルト(50 req/s, burst 100)に加え、署名検証を持たない`POST /webhooks/ebay/platform-notifications/{token}`のみ個別に絞ってある(5 req/s, burst 10 — 詳細は上の「eBay Platform Notification abuse対策」)。署名/HMAC検証がある他の公開ルート(REST Notification API、Stripe webhook)はデフォルトの共通スロットルのみで十分と判断(悪用の実害が「無駄なLambda起動」程度に収まるため)。`/signup`は共有招待コードでゲートされておりレート制限は共通デフォルトのみ — ブルートフォース対策として招待コードのローテーションは運用側の手作業。
- **Lambda同時実行数の上限**: 従来、全Lambdaが予約なし(アカウント共有プール、デフォルト1000)だった。SQSキューの深さに応じて並列度が跳ね上がる4つのワーカー(`AiGenerateWorker`/`EbaySyncWorker`/`InventorySyncWorker`/`EbayPlatformNotificationDispatcher`)だけ`reservedConcurrentExecutions`を明示的に設定(それぞれ10・10・10・5)。理由は二つ: (1) BASE/eBay/Bedrock・OpenAI側のアカウント単位レート制限を超えて無駄にLambda起動→即429を繰り返すのを防ぐ、(2) 想定外のバーストが起きても、admin-apiや各webhookが使うアカウント共有の同時実行プールを食い潰さないようにする。値は正確なAPI制限から逆算したものではなく保守的な初期値 — 実トラフィックが乗った後、CloudWatchの新設`*ThrottleAlarm`(`infra/lib/monitoring-stack.ts`)の発火状況を見て調整する前提。
  - **実デプロイで判明した落とし穴**: このAWSアカウントのLambda「Concurrent executions」クォータは、AWSの既定値1000ではなく**10**(AWSが許す最低値)だった — 新規/利用実績の浅いアカウントがまだ自動引き上げされていないためと見られる。AWSは常時アカウント全体で最低10の「unreserved」実行枠を残すことを強制するため、**アカウント全体の上限が10の状態では、たった1つの関数に1でも予約すると即座にデプロイが失敗する**(`decreases account's UnreservedConcurrentExecution below its minimum value of [10]`)。そのため`PlatformConfig.lambdaConcurrencyLimitsEnabled`(既定`false`)を新設し、`reservedConcurrentExecutions`は実際にはこのフラグがtrueの時だけ適用されるようにした(`infra/lib/lambda-stack.ts`のmakeFn)。既定はfalseなので、クォータが低いアカウントでも他の変更まで巻き込まれてデプロイ不能になることはない。Service Quotasへクォータ引き上げ(1000への`RequestServiceQuotaIncrease`、`lambda`サービスの`L-B99A9384`)はリクエスト済みだが、自動承認される保証はない — `GetServiceQuota`で実際に引き上げられたことを確認してから`--context lambdaConcurrencyLimitsEnabled=true`を付けて再デプロイすること。スロットルアラーム(`*ThrottleAlarm`)自体はこのフラグに関係なく常時有効 — アカウント単位のスロットリングも同じCloudWatchメトリクスに現れるため、予約なしの状態でも検知の価値がある。

### WAF/CloudFrontの本番適用と、direct execute-api URLの制限

**現状(round 15完了時点)**: `infra/lib/cloudfront-stack.ts`のWAF付きCloudFrontディストリビューションは技術的に完成している(`CACHING_DISABLED` + `OriginRequestPolicy.ALL_VIEWER`で認証ヘッダ・生bodyともに素通し確認済み)が、**デフォルトでは何もこれを使っていない**。`PlatformConfig.apiEntrypoint`(`infra/lib/config.ts`)が`"direct"`(既定)か`"cloudfront"`かを1箇所で決める:

- `"direct"`(既定・現状維持): `BASE_OAUTH_REDIRECT_URI`・eBay webhook宛先・管理画面のAPI URLは全部これまで通り直接execute-apiのURL。WAFは立っているが本番トラフィックは一切通らない。
- `"cloudfront"`: 上記すべてがCloudFrontのURLに切り替わる。**同時に**、CloudFrontが注入するシークレットヘッダ(`X-CloudFront-Secret`、Secrets Manager `cloudfront-shared-secret`から自動生成)をLambda側の`requireCloudFrontOrigin`(`services/lambdas/shared/src/cloudfront-origin.ts`)が検証するようになり、このヘッダを持たない直接execute-apiへのリクエストは403で拒否される。**HTTP API v2はresource policyもWAFの直接アタッチも非対応**(REST APIとの既知の違い、AWS公式ドキュメントで確認済み)なので、この「共有シークレットヘッダ」がAWS自身も推奨する代替策。

**なぜ自動で切り替えないか**: `BASE_OAUTH_REDIRECT_URI`はBASEの開発者コンソール側にも登録されており、Stripeのwebhook宛先もStripeダッシュボード側の設定。このコードベースだけでは変更できない。ここを揃えずに`apiEntrypoint`だけ切り替えると、新規BASE接続とStripe webhook配信がその場で壊れる。

**切り替え手順(この順序を守ること)**:

1. BASEの開発者コンソールで、このアプリのOAuthアプリ設定のredirect_uriを`https://<CloudFrontドメイン>/oauth/base/callback`に**追加**(既存の直接URLを消すのはまだ早い — 後述)。
2. Stripeダッシュボード → Webhooks で、エンドポイントURLを`https://<CloudFrontドメイン>/webhooks/stripe`に更新(またはCloudFront宛の新エンドポイントを追加)。
3. `apps/admin/.env.local`(gitignore対象、Amplifyのビルド設定ではなくローカルのビルド時にJSへ焼き込まれる)の`NEXT_PUBLIC_API_BASE_URL`をCloudFrontのURLに変更し、管理画面を再ビルド・再デプロイ。
4. `cdk deploy --all --context apiEntrypoint=cloudfront ...`(または`deploy.yml`のworkflow_dispatch入力にcontextを追加)を実行。これでLambda側のURL群とCLOUDFRONT_SHARED_SECRETが切り替わる。
5. 管理画面から実際にBASE/eBay接続・Stripe課金・商品同期が新URL経由で動くことを確認。
6. 問題なければ、eBayの各webhook購読(`POST /admin/ebay/webhook-setup`・`POST /admin/ebay/platform-notification-setup`)をテナントごとに再実行してCloudFront URLへ再登録。
7. 数日〜1週間、旧URL(直接execute-api)への到達がないことをCloudWatch Logsで確認できたら、BASEコンソールから旧redirect_uriを削除。

**ロールバック**: `apiEntrypoint`を`"direct"`に戻して再デプロイすれば、Lambda側は即座に旧URL/旧設定に戻る(BASE/Stripe側は手順1・2で「追加」しているだけなので、消していなければそのまま両対応の状態を維持できる)。

## デプロイフローとDB migration

CDKスタック間のexport/import順序問題やLambda個別デプロイといったAWS CDK特有の課題はもう存在しない(Vercelは単一アプリとしてビルド・デプロイするため)。今も有効な運用方針は一つだけ: **破壊的なスキーマ変更はexpand/contract方式で行う**(まず新しい列/形を追加 → コードを新形式に対応させてデプロイ → 十分な期間後に旧列を削除する別のmigrationを出す)。これにより「新コード + 旧schema」の組み合わせでも動き続けられる状態を常に保つ。

migrationの実行は`POST /api/ops/db-migrate`(`docs/vercel-cron-setup.md`参照)。drizzleのmigratorは適用済みmigrationを自分のテーブルで管理するため、何度実行しても安全(新しいmigrationがなければ何もしない)。

## モノレポ構成

```text
packages/
  core/            共通ドメイン型・ChannelAdapter interface・冪等性ユーティリティ
  db/               Drizzleスキーマ・DBクライアント(Supabase Postgres)・在庫CAS・jobsテーブル
  adapters/base/    BASE APIアダプタ(OAuth・商品取得・在庫更新)
  adapters/ebay/    eBay APIアダプタ(OAuth・Inventory API出品・在庫更新)
  ai/               AI生成サービス + ガードレール(Gemini/OpenAI切替可能)
services/lambdas/   旧AWS Lambda由来のビジネスロジック。今はapps/admin自身のRoute Handlerから
                    呼ばれる通常のワークスペースパッケージ(AWS固有の実行環境ではない)。
  shared/           DB接続・暗号化・jobsテーブルキュー・監査ログ等の共通ヘルパー
  oauth-base/       BASE OAuth callback(公開)。authorize-urlの発行はadmin-apiの認証済みroute
  oauth-ebay/       eBay OAuth callback(公開)。authorize-urlの発行はadmin-apiの認証済みroute
  product-fetch/    BASE商品ポーリング→商品マスター反映(Supabase pg_cron)
  ai-generate-worker/  AI生成ワーカー(jobsテーブル)
  ebay-sync-worker/    eBay出品/更新ワーカー(jobsテーブル)
  sales-poller/     BASE/eBay売却検知(Supabase pg_cron)
  inventory-sync-worker/ 在庫同期・二重販売対策(jobsテーブル)
  inventory-diff-check/  在庫差分チェック(Supabase pg_cron、日次)
  tenant-offboarding/    解約テナントのmarketplace delist + OAuth revoke(Supabase pg_cron、1時間毎)
  admin-api/        管理画面向けAPI(apps/admin/app/admin/[...path]からルーティング)
apps/admin/         Next.js管理画面 + 全APIルート(Vercel)。全Lambdaハンドラの統合先は
                    app/admin・app/oauth・app/webhooks・app/api/{cron,jobs,ops}配下のRoute Handler。
```

AWS(CDK/Lambda/API Gateway/SQS/EventBridge/Cognito/Secrets Manager/SES/Bedrock/CloudFront)から
Vercel + Supabaseへの移行が完了している。各サービスの対応関係・実際のデプロイ手順は
`docs/vercel-env-vars.md`・`docs/vercel-cron-setup.md`・`docs/vercel-external-integrations-setup.md`
を参照。このREADMEの以下のセクションは移行前のAWSアーキテクチャについて書かれた歴史的な記録であり、
設計判断の「なぜ」の部分(eBay通知の悪用対策、OAuth stateの署名、冪等性の設計等)は今も有効だが、
具体的なデプロイ手順(CDK bootstrap・Cognito・SES・CloudFront/WAF)はもはや実行対象ではない。

## セットアップ

```bash
corepack enable
pnpm install
pnpm -r run build
pnpm -r run typecheck
pnpm -r run test
```

## デプロイ

AWS CDK/GitHub Actions経由のデプロイは廃止した。今はVercelのGitHub連携(push時自動デプロイ)+ Supabaseのみで、CDK bootstrapやOIDCロール、GitHub Environment承認ゲートは存在しない。実際にゼロから本番稼働まで持っていく際は、以下の3ドキュメントを順に使う:

1. `docs/vercel-env-vars.md` — Vercelプロジェクトに設定する環境変数の一覧(`DATABASE_URL`・暗号化キー・Supabase・メール・AIプロバイダ等)。
2. `docs/vercel-cron-setup.md` — 旧SQS/EventBridge相当のジョブ/スケジュール系ルートをSupabase pg_cron経由で起動する設定、および`db-migrate`の初回実行手順。
3. `docs/vercel-external-integrations-setup.md` — BASE/eBay/ShopifyのOAuthリダイレクト先、StripeのWebhookエンドポイントを実際のVercel URLに向ける手順。

通常の運用フローは、mainへのPRマージ → Vercelが自動でビルド・デプロイ(プレビュー環境はPR単位、本番環境はmainブランチ)。DBマイグレーションは`packages/db/migrations/*.sql`を追加した後、`docs/vercel-cron-setup.md`の`POST /api/ops/db-migrate`を実行する。

## セキュリティ

- APIキー・OAuthトークンはGitHub/DBに平文保存しない(テナント毎のOAuthトークンはAES-256-GCM暗号化してDBに、アプリ単位のAPIキーはVercelの環境変数に保存)。
- 本番デプロイ・商品公開(eBay出品)は人間承認が必須な設計。

### TOTP(MFA)紛失時の復旧手順

Supabase Authは全アカウントTOTP必須(MFA enroll必須)で、セルフサービスの復旧フローは現状存在しない。認証アプリの機種変更・紛失を店舗から連絡された場合、運営者は以下の手順で本人確認の上MFAを再設定する。

1. **本人確認**: 登録メールアドレス宛に確認メールを送り、返信または別の合意済み手段(電話等)で本人であることを確認する。契約情報(会社名・登録メール)が一致することを確認してから次に進む。
2. **MFA設定の解除**: Supabaseのservice roleキーを使い、該当ユーザーの登録済みファクターを削除する(`services/lambdas/shared/src/auth.ts`の`supabaseAdmin()`と同じクライアントで実行できる)。
   ```ts
   const { data: { factors } } = await supabaseAdmin().auth.admin.mfa.listFactors({ userId });
   for (const factor of factors) {
     await supabaseAdmin().auth.admin.mfa.deleteFactor({ id: factor.id, userId });
   }
   ```
3. **店舗へ案内**: 次回ログイン時にTOTPの再設定画面(QRコード)が表示される旨を伝える。パスワード自体は変更不要(紛失は認証アプリのみが対象の場合)。
4. **監査ログへの記録**: 対応した日時・担当者・確認方法を運営側の記録(スプレッドシート等)に残す — このサービス自体の `audit_log` はテナント操作を記録する仕組みであり、運営者によるSupabase Auth操作はその対象外のため、別途手元で記録すること。

パスワード自体も忘れている場合は、`supabaseAdmin().auth.admin.updateUserById(userId, { password: "..." })`で新しいパスワードを設定し、上記と合わせて案内する。セルフサービス化(店舗側で完結する復旧フロー)は将来の改善候補。
