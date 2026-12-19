# Vercel環境変数一覧(AWSから無料枠スタックへの移行で必要になった全て)

AWS時代はSecrets Manager・Cognito・CloudFormation出力に分散していた設定を、Vercelプロジェクトの環境変数(Project Settings → Environment Variables)1箇所に集約した。実際のSupabase/Vercelプロジェクトを作成した段階で、ここに挙げた値を全て設定する(このセッションでは実行できていない — 実際にデプロイする人向けのチェックリスト)。

## クライアント公開(`NEXT_PUBLIC_*` -- 秘密情報ではない)

| 変数名 | 用途 |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | SupabaseプロジェクトURL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabaseの匿名(公開)キー。各テーブルのRow Level Securityが実際のアクセス制御。 |
| `NEXT_PUBLIC_API_BASE_URL` | APIの向き先。フェーズ5でAPIも同一Next.jsアプリに統合したため、未設定のままでよい(同一オリジン扱いになる)。 |
| `NEXT_PUBLIC_LEGAL_EMAIL` | 特定商取引法に基づく開示請求の問い合わせ先(監視必須のメールアドレス)。 |
| `NEXT_PUBLIC_OPERATOR_EMAIL` | `/ops`(運営者用クロステナントダッシュボード)ナビリンクの表示条件。サーバー側の`OPERATOR_EMAIL`と同じ値にする。 |

## サーバー専用(秘密情報 -- "Sensitive"としてマークする)

| 変数名 | 用途 | 導入フェーズ |
|---|---|---|
| `DATABASE_URL` | Supabase Postgresへの接続文字列(Transaction mode pooler経由)。 | 1 |
| `ENCRYPTION_MASTER_KEY` | テナント毎OAuthトークンのAES-256-GCM暗号化キー(32byte、base64)。 | 2 |
| `SUPABASE_URL` | Supabase Auth admin操作用(`NEXT_PUBLIC_SUPABASE_URL`と同じ値だが、サーバー側は別名で明示的に読む)。 | 3 |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Authのユーザー作成/削除、MFA管理に使うservice roleキー。**フロントエンドに絶対に漏らさない。** | 3 |
| `CRON_SECRET` | `/api/cron/*`・`/api/jobs/*`・`/api/ops/db-migrate`を叩く際の`Authorization: Bearer`検証値。詳細は`docs/vercel-cron-setup.md`。 | 4〜5 |
| `BASE_OAUTH_REDIRECT_URI` | BASE OAuthのredirect_uri(`https://<app>.vercel.app/oauth/base/callback`)。 | 元から |
| `SHOPIFY_OAUTH_REDIRECT_URI` | Shopify OAuthのredirect_uri(`https://<app>.vercel.app/oauth/shopify/callback`)。 | 元から |
| `EBAY_WEBHOOK_ENDPOINT_URL` | eBay Notification APIのチャレンジ応答計算に使う、このアプリ自身のwebhook URL。 | 元から |
| `EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL` | 同上、Platform Notifications用。 | 元から |
| `OPERATOR_EMAIL` | 運営者判定(admin-apiのrequireOperator)。`NEXT_PUBLIC_OPERATOR_EMAIL`と同じ値。 | 元から |
| `PLATFORM_ENV` | `prod`を設定すると、Stripeのテストモードキーでの起動や`ebayPlatformNotificationThrottle`等の一部本番限定チェックが有効になる。 | 元から |
| `EMAIL_FROM_ADDRESS` | Resendダッシュボードで検証済みの送信元アドレス。 | 6 |
| `RESEND_API_KEY` | Resend APIキー(SES代替)。 | 6 |
| `AI_PROVIDER` | `gemini`(既定、未設定でもこの値扱い)または`openai`。 | 6 |
| `GEMINI_API_KEY` | `AI_PROVIDER=gemini`(既定)の場合に必須。Google AI Studioで発行(無料枠あり)。 | 6 |
| `GEMINI_MODEL` | 省略時`gemini-3.1-flash-lite`(2026-12-19 以降に作ったキーでは 2.5 系は 404)。Gemini では無料枠のモデルを順に使う振り分け(STATE 決定 62)が使われるため、今は使われない。 | 6 |
| `AI_PROVIDER_BILLING` | `free` を入れると `GEMINI_API_KEY` を無料枠のキーとして扱い、原価0円で記録する。請求先なしのプロジェクトのキーなら `free`。 | 6 |
| `GEMINI_PAID_API_KEY` | 任意。請求先ありの別プロジェクトのキー。無料枠を使い切った日に、有料プランだけがその月の AI 予算の範囲でこのキーを使う。無料プランは使わない。未設定なら全員が翌日まで待つ。売上が出るまで入れない。 | 6 |
| `OPENAI_API_KEY` | `AI_PROVIDER=openai`を明示した場合のみ必須。 | 6 |
| `OPENAI_MODEL` | 省略時`gpt-4o-mini`。 | 6 |

## `{CHANNEL}_APP_CREDENTIALS`(JSON文字列、テナント非依存のアプリ資格情報)

`getAppCredentials(channel)`が`{CHANNEL大文字}_APP_CREDENTIALS`という名前の環境変数からJSONとして読む(ハイフンはアンダースコアに変換、例: `signup-otp` → `SIGNUP_OTP_APP_CREDENTIALS`)。旧AWSのSecrets Manager `ai-ec-platform/app-credentials/{channel}`シークレットの値を、そのままこの環境変数のJSON文字列として設定すればよい。

| 変数名 | 内容(JSONのキー) |
|---|---|
| `BASE_APP_CREDENTIALS` | `{ clientId, clientSecret }` |
| `EBAY_APP_CREDENTIALS` | `{ clientId, clientSecret, ruName, webhookVerificationToken }` |
| `SHOPIFY_APP_CREDENTIALS` | `{ clientId, clientSecret }` |
| `STRIPE_APP_CREDENTIALS` | `{ secretKey, publishableKey, priceId, priceIds: { pro }, webhookSigningSecret }`。`priceId`(Standardプランのprice)は必須で、`priceIds.standard`では代替できない。Proは`priceIds.pro`。webhookのキー名は`webhookSigningSecret`(`webhookSecret`ではない)。例は下記。 |
| `SIGNUP_OTP_APP_CREDENTIALS` | 署名用シークレットなど(signupハンドラのOTPチャレンジ用)。 |

`STRIPE_APP_CREDENTIALS`の例(1行のJSONとしてそのまま貼る。外側を引用符で囲まない。ライブキーとpriceは同じStripeアカウント・同じモードのもの):

```json
{"secretKey":"sk_live_...","publishableKey":"pk_live_...","priceId":"price_(Standard)","priceIds":{"pro":"price_(Pro)"},"webhookSigningSecret":"whsec_..."}
```

環境変数を変更したら、反映には再デプロイが必要。

ジョブ/スケジュール系ルートの起動設定(pg_cron)は`docs/vercel-cron-setup.md`、外部連携先(OAuth redirect_uri・Stripe webhook URL)の実際の向き先変更はフェーズ7で別途扱う。
