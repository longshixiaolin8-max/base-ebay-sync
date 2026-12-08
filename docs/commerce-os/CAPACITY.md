# 容量逆算(Reverse Capacity Engineering)

> **すべてモデル推定値です。実測値ではありません。**
> 係数(1ジョブあたりのD1行数、UIリクエスト数など)は `packages/core/src/capacity-model.ts` の
> `DEFAULT_COST_COEFFICIENTS` にある設計上の仮定です。負荷試験で実測した値に置き換えるまで、
> 受付可能店舗数の確定には使わないでください(V6.0指令 §10)。
>
> 無料枠の数値は V6.0 指令の初期値です。2026-12-08 時点でこの開発環境から Cloudflare の公式
> ページに接続できず、**最新の公式値は未確認**です(Open Questions 参照)。

再生成: `pnpm --filter @ai-ec/core build && node scripts/capacity-report.mjs`

## 前提

- 1店舗あたり: 新規登録 50件/日、変更イベント 20件/日、注文 10件/日、画像 5枚/商品
- 安全予算: 各無料枠の 70%
- 戦略
  - **naive**: 定期確認も含め、すべてを1件ずつQueueに積む(指令 §8 の単純モデル)
  - **batched**: 定期確認はCronの実行内で複数店舗まとめて処理し、Queueには実作業(登録・変更・注文)だけを積む
  - **adaptive**: batched に加え、変更のない時間帯は確認間隔を30分まで延ばす(1日12時間を活動時間と仮定)
- Queues は「メッセージ単位」で課金される前提(sendBatch でまとめても1メッセージ=1操作)。
  そのため、1メッセージに複数の作業を詰める(items/message)ことが実際の削減策になる。

## 結果

## A. Max tenants by strategy and interval (Standard 100%, 50 products/day, 20 changes, 10 orders)

| interval | naive | batched | adaptive | binding (adaptive) |
|---|---|---|---|---|
| 1min | 1 | 29 | 29 | queueOperations |
| 3min | 4 | 29 | 29 | queueOperations |
| 5min | 6 | 29 | 29 | queueOperations |
| 10min | 10 | 29 | 29 | queueOperations |
| 30min | 18 | 29 | 29 | queueOperations |

## B. Max tenants by registrations/day and plan mix (adaptive, 5min)

| products/day | Standard 100% | Standard 70%・Pro 30% | Standard 50%・Pro 50% | Pro 100% |
|---|---|---|---|---|
| 10 | 58 (queueOperations) | 58 (queueOperations) | 58 (queueOperations) | 58 (queueOperations) |
| 20 | 46 (queueOperations) | 46 (queueOperations) | 46 (queueOperations) | 46 (queueOperations) |
| 50 | 29 (queueOperations) | 29 (queueOperations) | 29 (queueOperations) | 29 (queueOperations) |
| 100 | 17 (queueOperations) | 17 (queueOperations) | 17 (queueOperations) | 17 (queueOperations) |
| 200 | 10 (queueOperations) | 10 (queueOperations) | 10 (queueOperations) | 10 (queueOperations) |

## C. Utilization at fixed tenant counts (Standard 70%/Pro 30%, 50/day, adaptive 5min)

| tenants | queue ops | worker req | D1 read | D1 write | within 70%? | MRR (tax incl.) |
|---|---|---|---|---|---|---|
| 1 | 2.4% | 0.1% | 0.2% | 0.8% | yes | ¥4,480 |
| 2 | 4.8% | 0.3% | 0.4% | 1.6% | yes | ¥8,960 |
| 5 | 12.0% | 0.6% | 1.0% | 3.9% | yes | ¥22,400 |
| 10 | 24.0% | 1.2% | 2.0% | 7.9% | yes | ¥44,800 |
| 20 | 48.0% | 2.5% | 4.1% | 15.8% | yes | ¥89,600 |
| 50 | 120.0% | 6.2% | 10.2% | 39.4% | NO | ¥224,000 |
| 100 | 240.0% | 12.5% | 20.4% | 78.8% | NO | ¥448,000 |
| 200 | 480.0% | 25.0% | 40.8% | 157.6% | NO | ¥896,000 |
| 500 | 1200.0% | 62.4% | 102.1% | 394.0% | NO | ¥2,240,000 |
| 1000 | 2400.0% | 124.8% | 204.2% | 788.0% | NO | ¥4,480,000 |

## D. Minimum target: 1 Standard + 1 Pro, 50/day each, 5min

- naive: queue 2208/day (22.1%), worker req 562 (0.6%), D1 write 2392 (2.4%), storage +0.93MB/day → 10.6 years to 70% of D1 storage; MRR ¥10,960
- batched: queue 480/day (4.8%), worker req 274 (0.3%), D1 write 1816 (1.8%), storage +0.71MB/day → 13.9 years to 70% of D1 storage; MRR ¥10,960
- adaptive: queue 480/day (4.8%), worker req 250 (0.3%), D1 write 1576 (1.6%), storage +0.71MB/day → 13.9 years to 70% of D1 storage; MRR ¥10,960

## E. Packing work items per queue message (Standard 70%/Pro 30%, 50/day, adaptive 5min)

| items/message | max tenants | binding | MRR at max (tax incl.) |
|---|---|---|---|
| 1 | 29 | queueOperations | ¥131,420 |
| 5 | 96 | d1RowsWritten | ¥431,080 |
| 10 | 97 | d1RowsWritten | ¥439,060 |
| 25 | 98 | d1RowsWritten | ¥442,040 |

## 読み方

- 単純モデル(naive・5分間隔)は指令 §8 と同じ **6店舗** になる(テストで再現済み)。
- 定期確認をQueueから外すだけで **29店舗**、1メッセージに5件以上詰めると **約96店舗** まで伸びる。
  この段階では D1 の書き込み行数(10万行/日)が先に限界に達する。
- 最低達成条件(Standard 1 + Pro 1、各50件/日、5分間隔)は、どの戦略でも無料枠の 25% 未満。
- 表Cの MRR は Standard 70%・Pro 30% の期待値(端数の店舗数を含む)。
- 画像は自前ストレージに保存しない前提(2店舗で 150MB/日、1年で約55GB になり無料枠に収まらないため)。
  BASE・eBay 側へ公式APIで直接アップロードする方式を Open Questions で検証する。
- DB を Supabase Free(500MB)のまま使う場合、保存容量は D1(5GB)より先に効く:
  2店舗で約0.7MB/日なら、70%(350MB)到達まで約1.3年。
