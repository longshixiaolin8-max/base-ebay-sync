# V3 計画: BASE・eBay の公式機能を使い切る + 出品者の「あったらいいな」

2026-12-24、利用者の指示「BASE と eBay の公式ドキュメントで色々できるのは全て利用するようにして完璧で唯一無二のサービス向上してください。ネットの声を拾いこんなんあったらいいな的な機能もつけれるならつけてください」。

継続開発ループ(30分ごと)は、V2-PLAN の残りより先に、この表の上から1つずつ作る。

## 調べたこと

### 公式ドキュメント(2026-12-24 に読んだもの)

- eBay: developer.ebay.com の OpenAPI(Inventory, Fulfillment, Account, Negotiation, Recommendation, Analytics, Finances, Marketing, Logistics, Metadata, Stores, Browse, commerce Feedback, commerce Message)。各呼び出しに必要な権限(scope)も OpenAPI から読んだ。
- eBay の「1日の呼び出し上限」の公式ページ(developer.ebay.com/develop/get-started/api-call-limits)は、ここからは 403 で読めなかった。上限は推測で決めず、このサービス側で控えめな上限を置く。
- BASE: docs.thebase.in/api の全28ページの一覧。orders/edit_status、items/edit_stock、categories、savings、delivery_companies を本文まで読んだ。

### 今使っているもの

- eBay: Inventory(商品・出品・場所)、Fulfillment(注文・追跡番号・キャンセルの確認)、Account(送料などの設定・プログラム)、Taxonomy、Media(写真)、Identity、Notification、Metadata(一部)。権限は sell.inventory / sell.fulfillment / sell.account / commerce.identity.readonly。
- BASE: items(一覧・詳細・追加・編集・写真)、orders(一覧・詳細)、users/me。権限は read_items / write_items / read_orders / read_users。

### 出品者が困りやすいこと(検索した範囲。記事・eBay 公式・eBay の掲示板。体験談の多くは有料記事で本文は読めていない)

- 出品と在庫の手作業: 転記ミス、手元で売れた商品が eBay に残る。eBay は在庫切れに厳しく、アカウント停止もある。
- 相場を調べるのに時間がかかる(出品者本人の声は見つからなかった。こちらの推測)。
- 英語のメッセージ対応が負担(出品者本人の声は見つからなかった。こちらの推測)。機械翻訳をそのまま載せると誤解を招く(eBay の出品ガイド)。
- 返品の悪用、返品時の関税、国ごとの通関、米国向け DDP(関税元払い)の必須化。
- 評価(フィードバック)のお願いを自動にする(eBay 向けツールの多くが売りにしている機能。出品者本人の声ではない)。
- eBay の「ウォッチしている人へのオファー送信」が使いにくい・動かないという声(eBay Community)。
- BASE は 2026-03 から「かんたん海外販売」(BASE が海外発送を代行)を全ショップに標準提供。BASE の自分の店に来た海外客に売る仕組みで、eBay の買い手に届けるこのサービスとは役割が違う。

## 作る順番

### A. 今の権限のまま作れるもの(お店の再接続なし)

| 順 | 機能 | 使う公式機能 | 書き込み | 状態 |
|---|---|---|---|---|
| A1 | eBay の相場チェック(出品中の同じような商品の価格帯) | Browse API item_summary/search(アプリの権限) | なし | 決定 99 |
| A2 | ウォッチしている人に値下げオファーを送る(赤字の下限より下げない) | Negotiation API findEligibleItems / sendOfferToInterestedBuyers(sell.inventory) | お店が押したときだけ eBay に送る | 決定 101 |
| A3 | バリエーション(サイズ・色)のある BASE 商品を eBay に出す | Inventory API inventory_item_group、BASE items/edit_stock(variation_stock) | 出品時 | 準備: 対応するまで eBay に出さない(決定 108)。本体は種類ごとの在庫を持つ DB の変更が必要 |
| A4 | eBay 注文の発送先を、その場で eBay から読んで見せる(保存しない) | Fulfillment getOrder(sell.fulfillment) | なし | 決定 107 |
| A5 | 在庫の変更を、商品情報と出品の両方に1回で送る(まとめて送る使い方は、止めるのが遅くなるのでしない) | Inventory bulkUpdatePriceQuantity | 今と同じ | 決定 112 |
| A5b | eBay が規約違反の疑いで止めている出品(listingOnHold)を知らせる。直さないと終了させられる | Inventory getOffers(決定 111 の1日1回の読み取り) | なし | 決定 113 |
| A6 | カテゴリごとの出品ルール確認(状態・返品・安全表示の要件) | Metadata getItemConditionPolicies / getReturnPolicies / getProductSafetyLabels / getRegulatoryPolicies | なし | 状態: 決定 114。返品: 返品ポリシーは必ず付けて出すので確認は不要。安全表示: 未対応(US での要否は未確認) |
| A7 | BASE のショップカテゴリから eBay カテゴリを推定 | BASE categories / item_categories(read_items) | なし | 決定 139 |
| A8 | 出品前の出品手数料の見積もり | Inventory offer/get_listing_fees | なし | 決定 141 |

### B. eBay・BASE の権限を足す必要があるもの(利用者の判断が必要)

権限を足すと、お店は eBay(または BASE)をつなぎ直す必要がある。さらに eBay は、このアプリの鍵に許可されていない権限を求めると、すべてのトークン更新を断る(sell.listing.read で実際に起きた、config.ts の注記)。そのため、本番の鍵でその権限が許可されているかを、利用者が eBay の開発者画面で確かめてから行う。

| 機能 | 必要な権限 |
|---|---|
| 閲覧数・表示回数・売れやすさ | sell.analytics.readonly |
| 注文ごとの本当の手数料と入金予定(利益を正確に) | sell.finances(apiz.ebay.com) |
| 評価の自動お礼・評価への返信 | commerce.feedback |
| 買い手メッセージを日本語で読み、返事を英語で送る | commerce.message |
| セール(値下げ)・まとめ買い割引(無料の販促) | sell.marketing |
| 支払いの異議(チャージバック)のお知らせ | sell.payment.dispute |
| BASE の注文を「発送済み」にし、追跡番号を送る | BASE write_orders |
| BASE の振込申請の一覧 | BASE read_savings |

### C. ほかのサービスの良いところ(2026-12-27、利用者の「既存のサービスの利点も取り入れてください」)

調べた範囲は検索の要約(各社の公式ページと紹介記事)。画面を実際に使ってはいない。多くは会社の宣伝なので、効果の数字は採らない。

| 良いところ | どこにあるか | このサービス | 順 |
|---|---|---|---|
| 売れたら、ほかの売り場の在庫を自動で減らす | Vendoo、CROSS MALL | ある | - |
| 手数料・送料・関税を入れた利益の計算 | 日本の eBay 向けの記事で勧められている | 決定 186〜189 | - |
| 注文と発送を1か所で見る | CROSS MALL、WASABI SWITCH、らくらく在庫 | ある | - |
| 出品の文のひな形 | 3Dsellers、List Perfectly | ある(定型文) | - |
| 長く売れていない商品をまとめて見て、手を打つ | Vendoo(まとめて再出品)、Nifty(オファー送信) | 決定 191(長い順の一覧、足りないところ、値下げ、オファー) | - |
| 出品の点検(題名の長さ・写真の枚数・詳細項目の空き) | Crosslist、Nifty の出品の改善 | 決定 191(売れていない商品)と 192(出す前) | - |
| 出品する日時を選ぶ | Vendoo | ない。Inventory API の offer に listingStartDate がある | C3 |
| 発送の作業リスト | CROSS MALL、らくらく在庫 | 注文を1件ずつ | C4 |
| 国ごとの値段 | eBaymag | ない。いまは1つの値段に全部入れる | 調べてから |
| 写真の背景を消す | Vendoo(PhotoRoom) | ない。有料の部品が多いので、無料でできる方法が見つかるまで作らない | 保留 |

- 再出品(終了して出し直す)は自動にしない。出品手数料の対象になり、承認のない出品にもなる。C1 では、値下げ・オファー・題名や写真の見直しを先に勧める。

### 作らないもの

- Promoted Listings(広告)の自動化: 広告費がかかる。お店が自分で決めること。
- eBay Logistics(ラベル購入): 料金がかかり、主に米国内向け。
- 公式に無いことの推測: 売れた価格(Sold)の相場は Browse API では取れない(出品中のみ)。「売れた相場」とは書かない。
