# Self-Financing Enterprise AI Commerce OS: プロジェクト状態

最終更新: 2026-12-08。このファイルが V14.0 指令(V12・V13 を継承)の進捗の正本です。
各作業の完了時に更新します。

## Goal

BASE に商品を登録するだけで、AI が翻訳・タイトル・カテゴリ・属性・価格・品質検証を行い eBay へ自動出品する商用 SaaS。
自己資金0円・顧客がいない段階の固定費0円で始め、顧客の先払い収益で処理能力を広げる。
既存の Stripe 料金、既存の機能・データ・契約は維持する。

## Current State(2026-12-08)

| 領域 | 状態 |
|---|---|
| 本番 | Vercel(Hobby、`base-ebay-sync-kjo2`)+ Supabase Free(Postgres・Auth・pg_cron)+ Resend + Gemini + Stripe(live) |
| AWS | ソースコードから AWS SDK と CDK への依存はなくなった。CloudFront 用ヘッダ検査は `CLOUDFRONT_SHARED_SECRET` 未設定なら素通しで、本番は未設定 |
| 料金 | Pricing Registry(`packages/core/src/pricing-registry.ts`)が正本。Free ¥0・Standard ¥2,980・Pro ¥7,980・Business ¥34,800(税込)。販売中は Standard と Pro のみ |
| 商品上限 | Free 20・Standard 1,500・Pro 10,000・Business 50,000 件(同時管理数、V14)。売り切れ商品のアーカイブで枠を再利用できる |
| 自動出品 | 事前承認(既定はオフ・手数料への同意が必須)の条件を満たす下書きを、人のクリックなしで eBay に出品する(V14)。PR #67 までは自動化率が構造的に 0% だった |
| AI上限 | 月間件数・日間件数(日本時間)・月間AI原価予算の3つを、1トランザクションでまとめて予約する。上限に達した処理は捨てずに、翌日または翌月まで待機させる |
| 外部料金 | `packages/core/src/provider-pricing.ts` に集約。全値が**未確認**(公式サイトへこの環境から接続できない) |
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
   V12 §5 により、正当な契約は Pro 相当の権限で扱う(`resolvePlanFromPriceId` → `pro`)。2026-12-08 時点で契約者は0人。
3. **商品上限は「同時管理数」で数える。**
   1つの商品マスターは、何チャネルに出品していても1件。
   アーカイブ済みの商品は、在庫が0のときだけ数えない。
   在庫が残る商品はアーカイブを拒否し、アーカイブ後に在庫が戻った商品は自動的に再び数える。
   これで、販売中の商品を隠して上限を逃れることはできない。
4. **数え方と追加を競合させない。**
   上限チェックと追加・アーカイブ解除は、テナント単位のアドバイザリーロックで直列化する(既存の product-fetch と同じロック)。
5. **ダウングレードしても何も削除しない。**
   上限を超えている間は新規取り込みだけを止め、既存商品の在庫同期は続ける(既存の挙動)。
6. **eBay 同期の月間上限は、AI 日間上限から逆算する(暫定値)。**
   - Free 300、Standard 4,000、Pro 10,000、Business 60,000。
   - 例: Standard は AI 100件/日 + 変更20件/日 × 31日 = 3,720。
   - 実測後に見直す。
7. **インフラは Cloudflare Workers + Supabase PostgreSQL(V12 §3 で確定)。**
   - D1 への全面移行はしない。実測で利点が明確になったときだけ再検討する。
   - 理由: 現行 DB は Postgres 固有の機能に依存している。具体的にはアドバイザリーロック、`FOR UPDATE SKIP LOCKED`、jsonb、timestamptz。
8. **Business と Free は定義して強制するが、まだ売らない。**
   - Business: Stripe の Product・Price 作成は本番 Stripe の変更なので、管理者の承認待ち。
   - Free: 無料体験の終了後に Free へ移すのか、終了後は停止のままか(PR #66 の方針)が未決。
   - 販売可能なプランは `sellablePlanIds()`(Stripe Price があり、受付中のもの)だけで、signup と UI はこれを使う。
9. **AI 処理は「予約 → 実測で精算」。**
   - 推論の前に、モデルの最大原価(出力 8,192 トークンの上限は API に送って強制)を予算から予約する。
   - 完了後は、プロバイダーが返す実トークン数で精算する。失敗時は件数と原価をすべて返す。
   - AI プロバイダーは既定で「有料」と見なす。`AI_PROVIDER_BILLING=free` のときだけ原価0円で数える。
   - Free(予算0円)は、無料のプロバイダーでしか AI を使えない。
10. **AI 上限に達しても在庫・注文同期は止めない。**
    AI のジョブだけを `deferJob` で上限の解除時刻まで遅らせる。試行回数は消費しない。
11. **料金・上限・原価予算は registry の2ファイルにだけ書く。**
    - `pricing-registry.ts`: 自社の料金・上限・原価予算。
    - `provider-pricing.ts`: 外部の料金・無料枠・商用利用条件と、その確認日。

12. **自動出品は「事実を何も推測していない下書き」だけ(V14 §3)。**
    - 問題: ガードレールは真贋を「確認済み」にしないため、`needsHumanReview` が常に true になる。そのため全件が人の承認待ちで、自動化率は 0% だった。
    - 対応: `needsHumanReview` はそのまま残し、自動出品の判定を別に設けた(`evaluateAutoPublish`)。
    - 出品する条件:
      - 商品の状態が、出品者の記載に基づく。
      - ブランド・素材・サイズについて、AI が推測した値を送らない。
      - ノーブランド品である(またはブランド品の許可が設定され、ブランドを出品者自身が記載している)。
      - 真贋を保証する英文を含まない。
      - 制限語句に該当しない。
      - 価格が範囲内で、1日の上限に空きがある。
    - 出品ワーカー側の既存の検査は外さない。内容の整合、価格の異常、eBay の必須項目、同期の信頼度の4つ。
    - 確認待ちにした理由は監査ログ(`ebay_auto_publish_held`)に残し、設定 › 自動出品 に表示する。

## Pricing Registry

`packages/core/src/pricing-registry.ts`(Stripe live 値は 2026-12-08 に読み取りで確認)

| プラン | 月額(税込) | Stripe Price | 管理商品 | AI 月/日 | AI原価予算/月 | BASE店舗 / eBay / 利用者 | 新規受付 |
|---|---|---|---|---|---|---|---|
| Free | ¥0 | なし | 20 | 20 / 5 | ¥0(無料AIのみ) | 1 / 1 / 1 | ×(導線が未決) |
| Standard | ¥2,980 | price_1UkHp5B2xz6AKQNbFRDo4vGY | 1,500 | 2,000 / 100 | ¥700 | 1 / 1 / 1 | ○ |
| Pro | ¥7,980 | price_1UkHp7B2xz6AKQNbhHaWHt2o | 10,000 | 6,000 / 300 | ¥2,200 | 2 / 2 / 3 | ○ |
| Business | ¥34,800 | なし(承認待ち) | 50,000 | 30,000 / 1,500 | ¥11,000 | 5 / 5 / 10 | × |
| 旧プラン | ¥7,000(税設定なし) | price_1UOYeaB2xz6AKQNb4VqK6KnD | Pro 相当 | Pro 相当 | Pro 相当 | Pro 相当 | × |

V14 §2 の暫定値。公開前の性能・採算検証で確定する。
- 在庫・注文の同期は、AI の利用枠を消費しない。
- 店舗数・eBay アカウント数・利用者数は registry に定義済みだが、複数店舗と従業員アカウントはまだ実装していない。

Standard と Pro の Product はどちらも `prod_VlpTUD4UgGEP8B`。旧プランの Product は `prod_VPNPZ8JUzdYfkC`。

## Entitlement Policy

- サーバー側で上限を強制する: 新規商品の取り込み(product-fetch)と、アーカイブ解除(admin-api)。
- 利用者には上限の 80%・90%・100% で通知する(請求・設定 › プラン)。100% のときは、取り込まれない理由と解決策を表示する。
- アーカイブ: `POST /admin/products/{id}/archive`。在庫が残っていれば 409 `product_still_for_sale` を返す。
- アーカイブ解除: `POST /admin/products/{id}/unarchive`。枠がなければ 409 `product_quota_exceeded` を返す。
- どちらの操作も監査ログに残す。
- AI 処理(ai-generate-worker、売れ残り改善提案、SNS台本)は `admitAiProcessing` を必ず通す。
  - 拒否時、ワーカーはジョブを遅延させる。
  - 管理画面の API は 429 を返し、`reason` は `monthly_limit`・`daily_limit`・`cost_budget` のどれか。
- `GET /admin/usage` は、AI の今月・今日の件数と、AI 原価予算の使用量を返す。
  - 利用者の画面では、原価を円ではなく割合(%)で表示する。

## Capacity Model / Cost Budget

- `docs/commerce-os/ECONOMICS.md`: V12 の単位経済と、Supabase 前提の容量。
- `docs/commerce-os/CAPACITY.md`: 旧 D1 前提の容量。
- **ほぼすべてがモデル推定値。** 実測は1商品あたりのDB行サイズだけ。

| 項目 | 値 |
|---|---|
| 固定インフラ費 | 0円(Stage 0〜2) |
| 有料化後の基本料金 | Workers Paid $5 + Supabase Pro $25 = 約¥4,800/月(¥160/USD、未確認) |
| AI原価/処理 | ¥0.343(推定。V12 §14 のトークン数とモデル配分、価格は未確認) |
| 最大利用時の貢献利益/契約 | Standard ¥1,915、Pro ¥4,908、Business ¥20,086(税・Stripe手数料・AI原価を差し引いた後。インフラ・サポート・法人税は差し引く前) |
| 有料化の損益分岐 | Standard 3契約、または Pro 1契約 |
| 無料のまま受け付けられる上限(V14 上限、全契約が商品上限まで使う場合) | Standard のみ 16、Standard 70%・Pro 30% で 9、Pro のみ 4、Business のみ 1。どれも最初に Supabase の DB 容量 500MB が足りなくなる |
| 実測した1商品あたりのDB容量 | 2,771〜6,258 バイト(商品・在庫・出品2件・AI下書き。`scripts/measure/row-bytes.sql`) |

## Treasury Policy

`packages/core/src/treasury.ts`。純粋な関数で、お金を使う処理は一切含まない。

- 利用可能資金は、銀行の確認済み残高から次を引いたもの: 消費税(10/110)、返金準備(5%)、チャージバック準備(2%)、次回の固定費、未払いの請求。
- Stripe の残高(入金予定・保留中)は表示するが、使えるお金としては数えない。
- 銀行残高の確認が7日より古い場合は「古い」とみなし、費用を伴う判断を保留する。
- 新規契約の受付判断(`admissionDecision`)の順番:
  1. Business は人が確認する。
  2. 最大利用時の使用率が 70% 以下なら受け付ける。
  3. 70% を超え、追加費用なしで増強できないなら待機リストに入れる。
  4. 増強に資金が足りないときも待機リストに入れる。
  5. 資金が足りても、有料化は管理者の承認を待つ。自動では行わない。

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
| `pnpm -r test` | 全パッケージ成功(数は PR 本文に記載) |
| 実 Postgres 16 | AI 予約の同時実行(300 並列で日間上限100件ちょうど、原価予算の超過なし、拒否時に途中まで予約された分が残らない)。`deferJob`。`DATABASE_URL` を設定して実行(CI は常に実行) |
| 行サイズの実測 | `scripts/measure/row-bytes.sql`。合成データ1万件で、圧縮が効く文章と効かない文章の両方を測定 |
| `pnpm -r typecheck` | エラーなし |
| `next lint` | エラーなし |
| `next build` | 成功 |

未実施: 負荷試験(Mock・Sandbox)、障害試験、E2E、Cloudflare 実機検証、1,000件の評価セットによる AI 品質評価。

## Open Questions(運営者の判断が必要)

0. **管理商品数を増やした V14 では、DB 容量が先に足りなくなる。**
   - Pro 4契約か Business 1契約で、Supabase Free の安全上限(500MB の 70%)に達する。
   - 1商品あたりの容量を実測した上限値(6.3KB)で計算。
   - 選択肢: 上限まで使う契約が出る前に Supabase Pro(月$25、未確認)へ移る / 1商品あたりの容量を減らす(AI 下書きの履歴を最新1件だけ残す、など)。

1. **無料体験の終了後:** Free プランに移すか、従来どおり請求画面以外を止めるか。
   - PR #66 の指示: 「一か月たったら機能ストップ」。
   - V12 では Free プランが定義された。
2. **Business の Stripe Product・Price(¥34,800/月、税込)を本番に作成してよいか。** 本番 Stripe の変更なので、承認待ち。
3. **AI の原価が上がったときの約束の守り方。**
   - 円安(¥200/USD)や高性能モデルの比率上昇では、予算が件数上限より先に尽きる。
   - 例: Standard 2,000件のうち、処理できるのは 972〜1,632 件(ECONOMICS.md E2)。
   - 選択肢: 件数を優先して低原価モデルへ自動で切り替える / 予算を優先して待機させる(現在の実装) / 予算を見直す。
4. **AI プロバイダーの課金区分。**
   - 本番の Gemini キーは無料枠か有料か。
   - 無料枠の場合、Google がデータを学習に使う可能性がある(未確認)。顧客の商品データを送ってよいか。
   - 現在は「有料」として原価を数えている。
5. **公式値の確認。** `provider-pricing.ts` の全値が未確認。
   - この環境は `developers.cloudflare.com`、`vercel.com`、`supabase.com` へ接続できない。
   - 商用公開の前に、運営者が確認して `verified` を更新する必要がある。
6. 画像: BASE・eBay への公式 API による直接アップロードで、自前ストレージを0にできるか(API 仕様の確認が必要)。

## Next Actions

0. **自動出品の実 API 検証(V14 優先1):**
   - eBay Sandbox のキーを入れたうえで、BASE 登録 → AI → 自動出品 → eBay Sandbox を一通り流す。
   - 成功率と処理時間を実測する。
   - キーが未設定のため、この環境では未実施。

1. **Cloudflare 互換性の検証(Phase 1):**
   - OpenNext で `apps/admin` を Workers 向けにビルドする。
   - `wrangler dev` でローカル起動し、Supabase との接続を確認する。
   - 本番デプロイには、運営者の Cloudflare アカウントが必要。
2. **AI Gateway:**
   - 翻訳キャッシュ、複数モデルの自動選択(低原価・高性能)、Workers AI クライアント。
   - 選択は予算の残りに応じて切り替える。
3. **Capacity Governor:** 日次の使用量を記録し、システム全体の無料枠の使用率で受付と並列度を制御する。
4. **管理者ダッシュボード:**
   - MRR・ARR・契約数・AI原価(実測、`ai_cost_mjpy`)・資金の状況(`treasuryPosition`)。
   - 事業・容量シミュレーター。
5. **公平なスケジューラー:** テナント別の重み付きキュー。Business の優先処理で Standard・Pro の在庫・注文同期を止めない。
6. **Mock・Sandbox での負荷試験:** 容量モデルの係数(行の読み込み数・キュー操作数)を実測値に置き換える。
