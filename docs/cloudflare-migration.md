# Cloudflare Workers への移行(Vercel Hobby からの移行)

運営者の決定(2026-12-08):本番を Vercel Hobby から Cloudflare Workers(無料プラン)へ移す。
理由:Vercel Hobby は非商用の個人利用に限られる(Vercel の利用規定。この環境から再確認できていない)。

## 1. 変わること

| 項目 | Vercel(現在) | Cloudflare(移行後) |
|---|---|---|
| アプリの実行 | Next.js(Vercel Functions) | 同じ Next.js を OpenNext で Worker 化(`apps/admin/worker.ts`) |
| 静的ページ | Vercel CDN | Workers Static Assets(Worker を通らない) |
| 定期実行 | pg_cron + pg_net を想定(**本番では未設定で、何も動いていない**) | Worker の Cron Trigger(毎分1本)。期限が来たルートを Worker 自身へのサービスバインディングで呼ぶ(`lib/cron-schedule.ts`)。キューを処理するだけのルートは、先に `/api/cron/dispatch` が1回の問い合わせで仕事の有無を調べ、仕事があるときだけ呼ぶ。**Supabase で pg_cron を有効にする必要はなくなる** |
| DB 接続 | 関数インスタンスごとに使い回し | リクエストごとに接続し、終了時に閉じる(Workers はリクエストをまたいだ接続の再利用を許さない。`lambda-shared/src/request-scope.ts`) |
| 秘密情報 | Vercel の環境変数 | Workers Secrets(`wrangler secret put`) |
| 変わらないもの | Supabase(DB・Auth)、Stripe、Resend、Gemini、全ルートの URL パス、`CRON_SECRET` による認証 |

## 2. この環境での検証結果(2026-12-08、ローカルの workerd)

| 検証 | 結果 |
|---|---|
| OpenNext ビルド | 成功 |
| バンドルサイズ | 8,477 KiB、gzip 1,614 KiB。無料プランの上限(3 MiB と認識、未確認)の 53%。CI で毎回測る(`pnpm run cf:check`) |
| 静的ページ(`/login`・`/dashboard`・`/ops`) | 200 |
| DB を使うジョブ(`sales-poller`・`product-fetch`・`dlq-redrive`・`capacity-governor`) | Workers 上でローカルの Postgres 16 に接続して成功 |
| 同時実行 | 40件・20件の同時リクエストがすべて 200。リクエストをまたいだ I/O エラーは 0件。終了後に残った DB 接続は 0本 |
| Cron Trigger | 毎分の発火で、期限が来た6ルートを Worker 自身経由で呼び出すことを確認 |
| Stripe webhook の署名検証 | 正しい署名は 200 で DB に記録、改ざんした署名は 400(Workers 版 Stripe SDK の同期検証が動くことを確認) |
| `CRON_SECRET` なしの呼び出し | 401 |
| **未検証** | ログインが必要な管理 API(Supabase Auth への問い合わせ)。この環境では Worker からの外部通信がプロキシ経由になり、偽の Supabase に届かないため。本番デプロイ後の確認項目に入れた |
| **未検証** | BASE・eBay・Shopify・Gemini・Resend との実通信(キーがない)。どれも `fetch` を使うだけで、Node 固有の通信はしていない |

## 3. 無料プランの制約とリスク(公式値は未確認)

| 制約(認識している値) | この構成での見込み |
|---|---|
| リクエスト数 10万件/日 | cron だけで約 8,800 件/日(テストで固定)。残りを画面・API・webhook が使う |
| CPU 時間 10ms/リクエスト | **最大のリスク。** DB や外部 API の待ち時間は数えないが、AI 下書きの処理やページの描画が 10ms を超えると、そのリクエストが失敗する。ローカルでは測れない。本番で `observability`(有効化済み)のログを見て判断する。超える場合は Workers Paid(月$5)が必要で、V14.1 の容量判定の「承認依頼」の対象 |
| 外部への同時接続 6本、サブリクエスト 50件/リクエスト | ジョブは1回の起動で処理する件数を絞っているため、当面は収まる見込み。超えた場合は1回あたりの件数を下げる |
| Cron Trigger の数 | 1本だけ使う |

## 4. 運営者の作業(ここからはアカウントが必要)

1. **Cloudflare アカウントを作る**(無料プラン、カード登録不要)。
2. **API トークンを発行する。** 権限は「Workers Scripts: 編集」と「Account Settings: 読み取り」。
   - Claude に作業させる場合:セッションの安全な入力フォームから `api.cloudflare.com` の認証情報として登録する。チャットには貼らない。
   - 自分で作業する場合:`npx wrangler login`。
3. **秘密情報を Worker に登録する。**(2026-12-08 実施済み。Claude が Vercel の値を `wrangler secret bulk` で登録)
   - 登録済み(13件):`DATABASE_URL`、`ENCRYPTION_MASTER_KEY`、`SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`、`CRON_SECRET`、`OPERATOR_EMAIL`、`PLATFORM_ENV`、`EMAIL_FROM_ADDRESS`、`RESEND_API_KEY`、`AI_PROVIDER`、`STRIPE_APP_CREDENTIALS`、`SIGNUP_OTP_APP_CREDENTIALS`、`ADMIN_APP_URL`(`https://base-ebay-sync.<サブドメイン>.workers.dev`)。
   - `SIGNUP_OTP_APP_CREDENTIALS` は Vercel で「Sensitive」(読み出し不可)だったため、新しい `otpPepper` を生成した。切り替えの瞬間に送信済みだった確認コードだけが無効になる。
   - `GEMINI_API_KEY`(無料枠のプロジェクトのキー)と `AI_PROVIDER_BILLING=free` は、2026-12-20 に運営者が Cloudflare のダッシュボード(Worker → Settings → Variables and Secrets、種類 Secret)で登録した。Text 型の変数は GitHub からのデプロイで消える設定(wrangler.jsonc に vars なし)なので、どちらも Secret 型で入れる。値は誰も読み出せないため、本番で実際に AI が動くかは最初の利用で確かめる。
   - `NEXT_PUBLIC_API_BASE_URL` は設定しない(空なら同じオリジンを使う)。
4. **デプロイする。** GitHub Actions の `Deploy to Cloudflare`(`.github/workflows/deploy-cloudflare.yml`)が、main への反映ごとに `pnpm run cf:deploy` を実行する。Actions タブから手動でも実行できる。
   - 必要なのはリポジトリのシークレット `CLOUDFLARE_API_TOKEN` だけ(Settings → Secrets and variables → Actions)。`NEXT_PUBLIC_*` とアカウント ID は公開値なので、ワークフローに既定値として書いてある。
   - **Claude のセッションからは静的ファイルを送れない。** セッションのプロキシが `api.cloudflare.com` への Authorization ヘッダーを保存済みトークンで上書きするため、静的ファイルのアップロード(短期の JWT で認証する)が 401 になる(2026-12-08 に確認)。秘密情報の登録など、API トークンだけで済む操作はセッションからできる。
   - URL は `https://base-ebay-sync.<アカウントのサブドメイン>.workers.dev`。
5. **確認する。** ログイン → ダッシュボード表示 → `/ops`。Cloudflare のダッシュボードで、Cron の実行と CPU 時間を見る。
6. **外部サービスに登録した URL を新しい URL に変える。**
   - Stripe の webhook エンドポイント(`/webhooks/stripe`)。新しい署名シークレットが発行されるので、`STRIPE_APP_CREDENTIALS` の `webhookSigningSecret` も更新する。
   - Supabase Auth の Site URL とリダイレクト URL。(今のアプリは Supabase が送るメールのリンクを使わないので、動作には影響しない。古い URL を残さないための作業。)
   - `ADMIN_APP_URL`、`EBAY_WEBHOOK_ENDPOINT_URL`、`EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL`、`BASE_OAUTH_REDIRECT_URI`、`SHOPIFY_OAUTH_REDIRECT_URI`。OAuth キーが未設定のチャネルは、キーを入れるときに新しい URL で登録する。
   - パスワード再設定には Supabase 側の設定は要らない。確認コードは、新規登録のコードと同じくアプリが Resend で送る(2026-12-09 に変更)。Supabase の標準のメールは、独自の SMTP を設定しないと文面を変えられず(リンクしか送れない)、プロジェクトのメンバーにしか届かないため使わない。
7. **Vercel を止める。** 新しい URL での動作を確認してから、Vercel のプロジェクトを一時停止する。確認が済むまでは Vercel を残し、問題があれば外部サービスの URL を戻すだけで元に戻せる。

### eBay Sandbox・BASE のキーを入れる(デモ・実 API 検証)

キーは1項目ずつ、Cloudflare の Worker の秘密情報として入れる。
- 入れる場所: Workers & Pages → `base-ebay-sync` → Settings → Variables and Secrets → Add。種類は **Secret**。
- 書き方: `{チャネル}_APP_{項目}` の名前に、値をそのまま入れる。JSON ではないので、スマホのキーボードが引用符を変えても壊れない。
- 従来の `{チャネル}_APP_CREDENTIALS`(JSON)も使える。両方あれば、項目ごとの値が優先される。
- `{チャネル}_APP_CLIENT_ID` が入るまで、管理画面はそのチャネルを「準備中」と表示する。

| 名前 | 値 | 入れる人 |
|---|---|---|
| `EBAY_APP_CLIENT_ID` | eBay 開発者ポータルの Sandbox の App ID(Client ID) | 運営者 |
| `EBAY_APP_CLIENT_SECRET` | 同じく Cert ID(Client Secret) | 運営者 |
| `EBAY_APP_RU_NAME` | User Tokens で作る RuName(下記) | 運営者 |
| `EBAY_APP_SANDBOX` | `true`(本番に切り替えるときは `false`) | 設定済み(2026-12-09) |
| `EBAY_APP_WEBHOOK_VERIFICATION_TOKEN` | eBay 通知の検証用の乱数 | 設定済み(2026-12-09) |
| `BASE_APP_CLIENT_ID` | BASE Developers のアプリの client_id | 運営者 |
| `BASE_APP_CLIENT_SECRET` | 同じく client_secret | 運営者 |
| `BASE_OAUTH_REDIRECT_URI`・`EBAY_WEBHOOK_ENDPOINT_URL`・`EBAY_PLATFORM_NOTIFICATION_ENDPOINT_URL` | Worker の URL から決まる値 | 設定済み(2026-12-09) |

外部サービス側で登録する URL(Worker の URL `https://base-ebay-sync.<サブドメイン>.workers.dev`):
- eBay 開発者ポータル → User Tokens → Get a Token from eBay via Your Application → RuName の「Your auth accepted URL」: `<Worker の URL>/oauth/ebay/callback`。OAuth を有効にする。この RuName の文字列を `EBAY_APP_RU_NAME` に入れる。
- BASE Developers のアプリのコールバック URL: `<Worker の URL>/oauth/base/callback`(`BASE_OAUTH_REDIRECT_URI` と完全一致が必要)。
- eBay Sandbox で出品を試すには、Sandbox のテストユーザー(売り手)を作り、管理画面の eBay 連携でそのユーザーでログインする。BASE には Sandbox がないため、実際の BASE ショップをつなぐ。

### eBay を本番に切り替える

順番を守る。1つ目を先にしないと、確認なしで本物の eBay に出品されうる(決定 100 で、つなぎ替えのときに自動でオフにもなる)。

1. 管理画面の「自動出品の設定」で、自動出品をオフにする。
2. 検証トークンを自分で決める(32〜80文字、英数字と `_` `-` だけ)。Worker の `EBAY_APP_WEBHOOK_VERIFICATION_TOKEN` と、次の手順の eBay の画面に、同じ値を入れる。チャットやリポジトリには書かない。
3. eBay 開発者ポータルで本番の鍵を有効にする。Alerts and Notifications → Production → Marketplace Account Deletion に、連絡先メール、通知先 `<Worker の URL>/webhooks/ebay/notifications`(`EBAY_WEBHOOK_ENDPOINT_URL` と完全一致)、検証トークンを入れて保存する。このサービスは eBay の利用者 ID と注文を保存するので、「データを保存しない」の免除は選ばない。
4. Production の鍵で RuName を作り、「Your auth accepted URL」を `<Worker の URL>/oauth/ebay/callback` にする。
5. Worker の `EBAY_APP_CLIENT_ID`・`EBAY_APP_CLIENT_SECRET`・`EBAY_APP_RU_NAME` を Production の値にし、`EBAY_APP_SANDBOX` を `false` にする。4つをまとめて反映する(混ざった状態ではつながらない)。
6. すぐに管理画面で eBay をつなぎ直す。つなぎ直すまでは古い接続が使えず、同期エラーが出る。eBay の出品は「確認待ち」に戻り、送料・支払い・返品の設定と発送元は空になる。
7. 送料・支払い・返品の設定と発送元を選び直し、1件だけ承認して、出品・価格・写真・在庫を確かめる。そのあとで自動出品をオンに戻す。

本番の鍵のシークレットを変えると、eBay の通知先 URL の署名も変わる。「売れたらすぐ知らせる」はつなぎ直したあとでもう一度オンにする。

独自ドメインを使う場合は、ドメインを Cloudflare に追加して Worker の Custom Domain に設定する(無料)。そのときは手順6の URL を独自ドメインで登録する。

## 5. 開発者向けコマンド(`apps/admin`)

| コマンド | 内容 |
|---|---|
| `pnpm run cf:build` | OpenNext で Worker をビルドする |
| `pnpm run cf:check` | バンドルサイズを無料プランの上限と比べる(アカウント不要) |
| `pnpm run cf:preview` | ローカルの workerd で起動する。`.dev.vars` に環境変数を書く(git 管理外)。`/__scheduled?cron=*+*+*+*+*` で cron を手動で発火できる |
| `pnpm run cf:deploy` | ビルド → サイズ確認 → デプロイ |

ローカルの workerd は、ループバック(127.0.0.1)への TCP 接続を許さない。ローカルの Postgres に繋ぐときは、コンテナ自身の IP アドレスで待ち受けさせ、`.dev.vars` の `DATABASE_URL` にその IP を書く。
