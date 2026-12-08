# ジョブ/スケジュール系ルートの起動設定(Vercel + Supabase pg_cron)

> **Cloudflare Workers へ移行する場合は、この手順は不要。** Worker の Cron Trigger が同じルートを同じ間隔で呼ぶ(`apps/admin/lib/cron-schedule.ts`、`docs/cloudflare-migration.md`)。この文書は Vercel に残す場合の手順として残す。2026-12-08 時点で、本番の Supabase には pg_cron・pg_net が入っておらず、この手順は実施されていない。

フェーズ5(「17個のLambdaハンドラをVercel API Routesへ統合」)で、旧SQSキュー+DLQ・EventBridge Scheduled Ruleに相当する10個のエンドポイントを`apps/admin`配下のRoute Handlerとして実装した。これらはAPI Gatewayや
EventBridgeのように「何かが自動的に叩いてくれる」仕組みを自分では持たないため、デプロイ後に外部から定期的にHTTPで叩く設定が別途必要。このドキュメントはSupabase/Vercelのアカウントが実在する段階で実行する手順(このセッションでは実行できていない)。

## 対象エンドポイント

| エンドポイント | 旧AWSでの相当 | 推奨間隔 |
|---|---|---|
| `POST /api/cron/product-fetch` | EventBridge `ProductFetchSchedule` | 15分 |
| `POST /api/cron/sales-poller` | EventBridge `SalesPollerSchedule` | 1分(prod)/15分(dev) |
| `POST /api/cron/inventory-diff-check` | EventBridge `InventoryDiffCheckSchedule` | 6時間 |
| `POST /api/cron/tenant-offboarding` | EventBridge `TenantOffboardingSchedule` | 1時間 |
| `POST /api/cron/dlq-redrive` | EventBridge `DlqRedriveSchedule` | 30分 |
| `POST /api/cron/capacity-governor` | (新設・V14.1 収益連動スケーリング) | 1日1回 |
| `POST /api/jobs/ai-generate` | SQS `ai_generate`キューのLambdaイベントソース | 1分 |
| `POST /api/jobs/ebay-sync` | SQS `ebay_sync`キューのLambdaイベントソース | 1分 |
| `POST /api/jobs/shopify-sync` | SQS `shopify_sync`キューのLambdaイベントソース | 1分 |
| `POST /api/jobs/inventory-sync` | SQS `inventory_sync`キューのLambdaイベントソース | 1分 |
| `POST /api/jobs/ebay-platform-notification-poll` | SQS `ebay_platform_notification_poll`キューのLambdaイベントソース | 1分 |

いずれも`Authorization: Bearer <CRON_SECRET>`ヘッダがないと401(`lib/cron-auth.ts`)。`CRON_SECRET`が未設定の場合は500で必ず失敗する(開け放しで動くことは絶対にない)。

Vercel Cronは無料のHobbyプランでは1日1回までしか実行できないため、1分間隔が必要な上記の大半はVercel Cronでは実現できない。**Supabase側のpg_cron(DB内蔵・無料枠)からpg_net経由でHTTPを叩く方式**をメインとする。EventBridgeの役割をDBそのものに持たせる、というフェーズ0時点の設計判断のとおり。

## 1. Vercel側の環境変数

- `CRON_SECRET`: 十分に長いランダム値(`openssl rand -hex 32`など)。このドキュメントの手順2で使う値と同じものを設定する。
- その他、このアプリ全体で必要な環境変数(`DATABASE_URL`・Supabase・メール・AIプロバイダ等)は`docs/vercel-env-vars.md`に一覧化してある。

## 2. Supabaseでpg_cron + pg_netを有効化し、ジョブを登録する

Supabaseダッシュボードの SQL Editor で実行(`pg_cron`と`pg_net`拡張はSupabaseで最初から利用可能):

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- base_url と secret は実際のVercelデプロイURL・CRON_SECRETの値に置き換える。
select cron.schedule('product-fetch', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/cron/product-fetch',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('sales-poller', '* * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/cron/sales-poller',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('inventory-diff-check', '0 */6 * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/cron/inventory-diff-check',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('tenant-offboarding', '0 * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/cron/tenant-offboarding',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('dlq-redrive', '*/30 * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/cron/dlq-redrive',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

-- V14.1: 1日1回(JST 9:17)。無料枠の使用量とStripe残高を測り、判断を記録して運営者に通知する。
select cron.schedule('capacity-governor', '17 0 * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/cron/capacity-governor',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('job-ai-generate', '* * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/jobs/ai-generate',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('job-ebay-sync', '* * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/jobs/ebay-sync',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('job-shopify-sync', '* * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/jobs/shopify-sync',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('job-inventory-sync', '* * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/jobs/inventory-sync',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);

select cron.schedule('job-ebay-platform-notification-poll', '* * * * *', $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/jobs/ebay-platform-notification-poll',
    headers := jsonb_build_object('Authorization', 'Bearer <CRON_SECRET>')
  );
$$);
```

pg_cronの最短間隔は1分(`* * * * *`)。eBayの売上ポーリングなど秒単位のリアルタイム性までは free tier では出せないが、旧EventBridgeの1分設定と同程度の遅延で収まる。

登録済みジョブの確認・削除:

```sql
select * from cron.job;
select cron.unschedule('product-fetch'); -- 名前を指定して個別に削除
```

## 3. DBマイグレーションの適用(`db-migrate`)

新しいSupabaseプロジェクトを作った直後、またはマイグレーションを追加した後に1回実行する(旧: `aws lambda invoke` でのワンショット実行に相当):

```bash
curl -X POST https://<your-app>.vercel.app/api/ops/db-migrate \
  -H "Authorization: Bearer <CRON_SECRET>"
```

## 4. 動作確認

- `curl -H "Authorization: Bearer <CRON_SECRET>" https://<your-app>.vercel.app/api/cron/product-fetch` が `{"ok":true,"result":null}` 相当を返すこと(product-fetchの`handler`は戻り値`void`)。
- `select * from cron.job_run_details order by start_time desc limit 20;` でpg_cron側の実行履歴・成否を確認できる。
- `/admin/sync/jobs`(管理画面の対応UIがあれば)、または`jobs`テーブルを直接SELECTして、`status`が`pending`のまま溜まり続けていないことを確認する。

フェーズ7(BASE/eBay/ShopifyのOAuth redirect_uri、StripeのWebhookエンドポイントURLを新しいVercelのURLに登録し直す)は別ドキュメントで扱う。
