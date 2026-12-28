# BASE eBay Sync: 作業の前に知っておくこと

BASE の商品を英語にして eBay に出し、在庫と注文をそろえるサービス。利用者は日本の個人の出品者で、プログラマーではない。
コードを読めば分かることは書かない。間違えたこと・毎回調べ直したことだけを1行で足し、200行を超えたら削る。
**このリポジトリは公開**: お店の情報・商品番号・テナントID・本番の URL・鍵を、コードにも PR にも書かない。試験には作り物の番号(`base-100000001` など)を使う。

## 確かめ方

- 1つの試験: `cd packages/core && pnpm exec vitest run src/<名前>.test.ts`
- packages や worker を直したら、使う側を試す前に `pnpm --filter @ai-ec/<名前> run build`(使う側は `dist` を読む)
- 実際の Postgres の試験は `DATABASE_URL` があるときだけ動く。無いと飛ばされるので「成功」と数えない。作業の途中でも止まることがあり、そのときも「飛ばされた」と出る。`pg_isready` で見て、止まっていたら `service postgresql start`
- 実際の Postgres の試験は、作った仮のお店を最後に消す。残ると、全部のお店を回る試験が遅くなって時間切れで落ちる
- 試験はパッケージごとに同時に、1つの DB で動く。全部のお店を回る処理の試験は、回るお店を自分のものだけに絞る(`price-guard` の `listWorkerEligibleTenants` の差し替えを見る)
- 全体の確認と取り込みは `ship-pr`、画面は `ui-preview`、出品文は `listing-text-check` のスキルを使う
- 直す前に、問題を再現する試験か実行を先に作る。直したあと同じものが変わったことを見せる
- 出す前に自分の差分を読み直し、「この条件を間違って通る入力」を3つ挙げて試験に足す(日本語の否定「〜ではありません」、仮定「〜の場合」、別の意味の同じ言葉)

## 間違えやすいところ

- `services/lambdas/*` は名前だけ Lambda。本番は Cloudflare Workers(`apps/admin`)で、main に入ると自動で反映される
- `docs/commerce-os/STATE.md` は約300KB。全部は読まず `grep -nE '^[0-9]{3}\. ' docs/commerce-os/STATE.md | tail` で最近の決定を見る。決定は続きの番号で `## Pricing Registry` の前に足す
- handler の試験は `@ai-ec/db` や `@ai-ec/lambda-shared` を差し替えている。新しく import した関数は差し替えにも足す
- `apps/admin` は `@ai-ec/core` の本体から値を import しない。`package.json` の `exports` にある個別の入口だけを使う(型は可)
- `package.json` を変えると取り込みのスクリプトが止まる(利用者の確認が要る)。画面に要る新しい判断は、入口を足さずに API の答えに入れる
- 保存のあとに読み直す画面では、打っている途中の欄を消さない(`kept-edit.ts`)。文を打つ画面には `useUnsavedGuard` を付ける
- `settings-disabled-note`・`auth-callout` は中身を横に並べる箱。中の文にリンクを足すときは文全体を `<span>` で包む(スマホで1文字ずつ縦に並ぶ)。文を1行足しただけの画面も `ui-preview` で開く
- 数字を打つ欄は `typedNumber`・`typedYen`・`typedDollars`・`plainNumber` で読む(全角・「,」・「円」)。読めない数を捨てたり、空欄や「制限なし」と同じに扱ったりしない。`type="number"` は使わない(スクロールで数が変わり、「1,5」が 15 になる)
- 同じ階層に並べる React の部品に同じ `key` を付けない。二重に描かれ、片方が動かない
- eBay に出すボタンは、どの画面・どの画面幅でも、確認を1回はさむ。直すときは `approve-ebay-listing` を呼ぶ場所を全部見る
- お店向けの答えに、全部のお店の合計や `tenant_id` が空の記録を混ぜない(別の人のメールアドレスが見える)。数えるときも必ず `tenant_id` でしぼる
- お店に見せる「きょう」「今月」は日本の日付で区切る(`packages/core/src/japan-time.ts`、画面は `apps/admin/lib/japan-date.ts`)。`setUTCHours` や `toISOString().slice(0, 10)` は、朝9時まで前の日になる
- 番号つきの API は、入力の形を見る前に、その番号がこのお店のものかを調べる(`other-shop.pg.test.ts` が全部の入口で確かめている)
- 説明文でほかの画面を指すときは、`apps/admin/lib/nav.ts` のメニューの名前をそのまま使う(「はじめに」のような、画面に無い名前で案内しない)
- eBay の権限(scope)は足さない。許可されていない権限を1つ混ぜると、全員のトークン更新が止まる
- 出品文は、日本語に書いてあることだけを英語にする。推測で事実を足さず、分からないものは未確認か eBay の "Unknown" にする

## してはいけないこと

- 本番の DB・BASE・eBay への書き込み、承認されていない出品、Stripe の本番・料金・利用枠の変更
- お金のかかる契約や有料 API への切り替え
- 利用者が頼んでいない DB の構造変更(`packages/db/migrations`)
- 強制プッシュ、他の人の PR や dependabot の PR に触ること
- 秘密の値を読む・表示する・設定すること

## 仕事の進め方

- GitHub の自動チェックは、公開なら無料で上限なし、非公開なら月2,000分まで(使い切ると本番反映も止まる)。非公開にしたら、小さな直しはまとめて1つの PR にする
- 1回に1つ。途中で終わらせず、main に入れられる状態で区切る。計画は `docs/commerce-os/V3-PLAN.md`
- 外部の API・手数料・為替は、公式の文書で確かめてから書く
- 2回繰り返した手作業は、スキルのスクリプトにする。守れないと困る決まりは、文章でなくスクリプトの検査にする
- 利用者への報告は日本語で短く。専門用語を避け、実際に確かめたことと確かめていないことを分ける
