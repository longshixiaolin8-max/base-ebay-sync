# 外部連携先(BASE/eBay/Shopify OAuth・Stripe Webhook)をVercelへ向ける

フェーズ7。AWS側は既に全て削除済みで今は何も稼働していないため、これは「稼働中のものを無停止で切り替える」作業ではなく、**Vercel上で初めて実際に動かす際の設定チェックリスト**。フェーズ5・6で実装済みのコードは、以下の設定が済めばそのまま動く(コード変更は不要)。実際のVercel/Supabaseアカウント・各社デベロッパーアカウントがある段階でユーザー自身が行う(このセッションでは実行できていない)。

前提: `docs/vercel-env-vars.md`の環境変数を全てVercelに設定し、`docs/vercel-cron-setup.md`の手順でpg_cron/pg_netも設定済みであること。以下、`https://<app>.vercel.app`は実際のVercelデプロイURL(独自ドメインを使う場合はそのドメイン)に読み替える。

## 1. BASE

1. BASEデベロッパーコンソール → このアプリのOAuth設定 → コールバックURL(リダイレクトURI)を`https://<app>.vercel.app/oauth/base/callback`に設定する。
2. Vercelの環境変数`BASE_OAUTH_REDIRECT_URI`を同じ値に設定する(`admin-api`の`GET /admin/oauth/base/authorize-url`がこの値をそのままBASEへの認可URLに埋め込む — BASEコンソール側の設定とこの環境変数は**完全に一致していないとBASEが拒否する**)。
3. `BASE_APP_CREDENTIALS`(`{clientId, clientSecret}`)に実クレデンシャルを設定。

## 2. eBay

eBayはOAuthのリダイレクト先を直接のURLではなく、eBay Developer Portal側で発行される**RuName**(実体はeBay側がホストする固定の中継URL)経由で管理している。

1. eBay Developer Portal → Application Keys → 対象アプリの「Your eBay Redirect URLs」設定で、使っているRuNameの「Auth accepted URL」「Auth declined URL」を`https://<app>.vercel.app/oauth/ebay/callback`に更新する。
   - 編集できない場合(ポータルの仕様によっては既存RuNameの宛先URLが編集不可のことがある): 新しいRuNameを発行し、その宛先を上記URLに設定した上で、`EBAY_APP_CREDENTIALS`の`ruName`フィールドを新しいRuName文字列に更新する。
2. `EBAY_APP_CREDENTIALS`(`{clientId, clientSecret, ruName, webhookVerificationToken}`)に実クレデンシャルを設定。
3. Vercelの環境変数`EBAY_WEBHOOK_ENDPOINT_URL`を`https://<app>.vercel.app/webhooks/ebay/notifications`、`EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL`を`https://<app>.vercel.app/webhooks/ebay/platform-notifications`に設定する(challenge応答のハッシュ計算に使う — eBayの仕様上、実際に呼ばれるURLと完全一致していないと検証に失敗する)。
4. eBay側のWebhook送信先登録そのものは、eBayダッシュボードでの手作業ではなく**このアプリ自身がeBayのAPIを叩いて行う**。管理画面にログインし(テナントごとに)、以下の2つの認証済みAPIを再実行する:
   - `POST /admin/ebay/webhook-setup`(REST Notification API購読。管理画面の「連携」設定にボタンがある)
   - `POST /admin/ebay/platform-notification-setup`(レガシーTrading API購読。同上)
   - 上記3.の環境変数が新しいVercel URLを指してさえいれば、この2つの呼び出しが新しいURLを使ってeBayに登録してくれる — eBay側のダッシュボード操作は不要。

## 3. Shopify

1. Shopify Partner Dashboard → このアプリの設定 → 「許可されたリダイレクトURL」に`https://<app>.vercel.app/oauth/shopify/callback`を追加する。
2. Vercelの環境変数`SHOPIFY_OAUTH_REDIRECT_URI`を同じ値に設定する。
3. `SHOPIFY_APP_CREDENTIALS`(`{clientId, clientSecret}`)に実クレデンシャルを設定。

## 4. Stripe

1. Stripeダッシュボード → 開発者 → Webhooks で、エンドポイントを新規作成(またはURLを更新): `https://<app>.vercel.app/webhooks/stripe`。
2. **新規作成した場合は署名シークレットが変わる** — 表示される`whsec_...`を`STRIPE_APP_CREDENTIALS`の`webhookSecret`フィールドに反映する(既存エンドポイントのURLだけを編集した場合は変わらない)。
3. `STRIPE_APP_CREDENTIALS`の`secretKey`も、本番運用に進める段階で`sk_test_...`から`sk_live_...`に切り替える(`PLATFORM_ENV=prod`の場合、admin-apiはtest modeキーでのcheckout-session作成を拒否する — `services/lambdas/admin-api/src/handler.ts`の`billing_not_live`チェック)。

## 5. 動作確認

- BASE: 管理画面の「連携」からBASE OAuthを開始し、最後まで接続完了できること(エラーなくコールバックが返ってくること)。
- eBay: 同様にeBay OAuth接続 → 上記2.4の2つのwebhook-setup APIが201を返すこと。
- Shopify: Shopify OAuthインストールフローが完了すること(`?shop=`パラメータ付きの正規インストールURLから)。
- Stripe: Stripeダッシュボードの対象Webhookエンドポイントで「テストイベントを送信」し、`POST /webhooks/stripe`が200を返すこと。
- `/admin/sync-errors`に`*_webhook_setup_failed`等のエラーが溜まっていないこと。

この4つが終われば、フェーズ8(`infra/`とAWS関連GitHub Actionsワークフローの削除)に進める。
