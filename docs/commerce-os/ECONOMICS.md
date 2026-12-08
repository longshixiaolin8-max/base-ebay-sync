# Unit Economics と Supabase 前提の容量(V12 §14・§15)

再現方法: `pnpm --filter @ai-ec/core build && node scripts/economics-report.mjs`

## 数値の扱い

| 種類 | 状態 |
|---|---|
| 1商品あたりのDB行サイズ | **実測**(2026-12-08、Postgres 16、`scripts/measure/row-bytes.sql`) |
| 外部の料金・無料枠 | **未確認**。V12 の初期値と、管理者の推定値。`packages/core/src/provider-pricing.ts` |
| AI のトークン数、モデル配分、追加処理率 | V12 §14 の初期試算値 |
| 行の読み込み数、キュー操作数、管理画面のリクエスト数 | 設計上の仮定(負荷試験で置き換える) |

この表の規模を、対応済みとして宣伝しない(V12 §14)。

## 結果

AI cost per processing (V12 §14 mix): ¥0.343
Paid-tier base fee (Workers Paid + Supabase Pro): ¥4,800/month at ¥160/USD

## E1. Per plan at maximum use (one subscription, per month)

| plan | price (incl. tax) | consumption tax | Stripe fee | AI cost (all processings) | AI budget | budget covers? | contribution | margin (ex. tax) | break-even vs paid infra |
|---|---|---|---|---|---|---|---|---|---|
| free | ¥0 | ¥0 | ¥0 | ¥7 | ¥0 | NO | ¥0 | 0.0% | — |
| standard | ¥2,980 | ¥271 | ¥107 | ¥687 | ¥700 | yes | ¥1,915 | 70.7% | 3契約 |
| pro | ¥7,980 | ¥725 | ¥287 | ¥2,060 | ¥2,200 | yes | ¥4,908 | 67.7% | 1契約 |
| business | ¥34,800 | ¥3,164 | ¥1,253 | ¥10,298 | ¥11,000 | yes | ¥20,086 | 63.5% | 1契約 |

## E2. Stress: the same plans when AI gets more expensive

| scenario | AI ¥/processing | Standard processings in budget | Pro | Business | Standard contribution |
|---|---|---|---|---|---|
| baseline (¥160/USD, 35% high model) | ¥0.343 | 2,000 / 2,000 | 6,000 / 6,000 | 30,000 / 30,000 | ¥1,915 |
| weak yen ¥200/USD | ¥0.429 | 1,632 / 2,000 | 5,129 / 6,000 | 25,648 / 30,000 | ¥1,902 |
| high model share 70% | ¥0.546 | 1,281 / 2,000 | 4,028 / 6,000 | 20,142 / 30,000 | ¥1,902 |
| all high model | ¥0.720 | 972 / 2,000 | 3,055 / 6,000 | 15,277 / 30,000 | ¥1,902 |
| tokens ×2 | ¥0.687 | 1,019 / 2,000 | 3,204 / 6,000 | 16,022 / 30,000 | ¥1,902 |

## F1. Max contracts on the Supabase stack (70% safety, every contract at its product limit, 12 months of history)

| mix | free tier | binding | paid base tier | binding |
|---|---|---|---|---|
| Standard 100% | 16 | dbStorage | 97 | queueOperations |
| Standard 70%/Pro 30% | 9 | dbStorage | 97 | queueOperations |
| Pro 100% | 4 | dbStorage | 79 | dbStorage |
| Business 100% | 1 | dbStorage | 18 | dbStorage |

## F2. Contract-count grid (Standard 70%/Pro 30%): which tier fits, and the money

| contracts | managed products (peak) | DB (peak) | busiest free resource | fits free? | fits paid base? | MRR (incl. tax) | contribution at max use (free infra) | (paid infra) |
|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 0MB | workerRequests 0.0% | yes | yes | ¥0 | ¥0 | ¥-4,800 |
| 1 | 4,050 | 36MB | dbStorage 7.2% | yes | yes | ¥4,480 | ¥2,813 | ¥-1,987 |
| 2 | 8,100 | 72MB | dbStorage 14.4% | yes | yes | ¥8,960 | ¥5,626 | ¥826 |
| 5 | 20,250 | 180MB | dbStorage 36.1% | yes | yes | ¥22,400 | ¥14,065 | ¥9,265 |
| 10 | 40,500 | 361MB | dbStorage 72.2% | no | yes | ¥44,800 | ¥28,130 | ¥23,330 |
| 20 | 81,000 | 722MB | dbStorage 144.4% | no | yes | ¥89,600 | ¥56,260 | ¥51,460 |
| 50 | 202,500 | 1804MB | dbStorage 360.9% | no | yes | ¥224,000 | ¥140,651 | ¥135,851 |
| 100 | 405,000 | 3609MB | dbStorage 721.8% | no | no (queueOperations 72.0%) | ¥448,000 | ¥281,302 | ¥276,502 |
| 500 | 2,025,000 | 18044MB | dbStorage 3608.8% | no | no (queueOperations 360.0%) | ¥2,240,000 | ¥1,406,508 | ¥1,401,708 |
| 1000 | 4,050,000 | 36088MB | dbStorage 7217.7% | no | no (queueOperations 720.0%) | ¥4,480,000 | ¥2,813,015 | ¥2,808,215 |
| 5000 | 20,250,000 | 180442MB | dbStorage 36088.4% | no | no (queueOperations 3600.0%) | ¥22,400,000 | ¥14,065,076 | ¥14,060,276 |
| 10000 | 40,500,000 | 360884MB | dbStorage 72176.7% | no | no (queueOperations 7200.0%) | ¥44,800,000 | ¥28,130,153 | ¥28,125,353 |

## F3. System-wide managed products -> database size (6,300 B/product measured upper bound)

| managed products | DB bytes | vs free 500MB | vs Pro 8GB |
|---|---|---|---|
| 1,000 | 6MB | 1.2% | 0.1% |
| 10,000 | 60MB | 12.0% | 0.7% |
| 100,000 | 601MB | 120.2% | 7.3% |
| 1,000,000 | 6008MB | 1201.6% | 73.3% |
| 10,000,000 | 60081MB | 12016.3% | 733.4% |

## F4. Daily automatic listings -> AI cost and queue operations (one queue message per item)

| listings/day | AI cost/month | queue ops/day (×3 per message) | vs free 10k/day | vs paid ~33k/day |
|---|---|---|---|---|
| 100 | ¥1,030 | 300 | 3.0% | 0.9% |
| 1,000 | ¥10,298 | 3,000 | 30.0% | 9.0% |
| 10,000 | ¥102,978 | 30,000 | 300.0% | 90.0% |
| 100,000 | ¥1,029,780 | 300,000 | 3000.0% | 900.0% |
| 1,000,000 | ¥10,297,800 | 3,000,000 | 30000.0% | 9000.0% |

## 読み方

### 採算

- 最大利用時でも、有料プランはどれも黒字(貢献利益率 63〜72%)。
- 貢献利益は、税込売上から消費税・Stripe手数料・AI原価を引いたもの。インフラ費・サポート費・法人税は引いていない。

### AI 予算

- 想定どおりの原価(¥0.343/処理)なら、件数上限を使い切っても予算内に収まる。
- 円安や高性能モデルの多用では、予算が先に尽きる。そのとき予算の範囲で処理できる件数は E2 のとおり。
- その場合の扱いは Open Question 3。

### 最初の制約は DB 容量

- V14 の上限で、全契約が商品上限まで使う場合、Supabase Free の 500MB が安全上限の 70% に達する契約数:
  - Standard のみ: 16契約
  - Standard 70%・Pro 30%: 9契約
  - Pro のみ: 4契約
- Business は1契約で 50,000 商品(約315MB)を持てるため、無料のままでは1契約まで。

### 有料化の時期

- Supabase Pro(8GB、未確認)に移った場合の上限:
  - Standard 中心: 約97契約(次の制約はキュー操作数。1メッセージ1作業の場合)
  - Pro のみ: 79契約
  - Business のみ: 18契約
- 作業を1メッセージにまとめれば、キュー操作数は数分の1になる(CAPACITY.md)。
- 有料化の基本料金 約¥4,800/月は、Standard 3契約で賄える。

### 超大規模(F2〜F4 の 500 契約以上)

- 有料の基本枠を超える。DB の分割、キューの詰め込み、API 上限の引き上げ申請が前提になる。
- 未検証の目標値。
