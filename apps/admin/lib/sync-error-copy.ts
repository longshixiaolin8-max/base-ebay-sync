import type { SyncError } from "@ai-ec/core";
import { DOUBLE_SALE_STEPS } from "@ai-ec/core/double-sale";
import { ebayReasonJa } from "./ebay-refusal-copy";

/**
 * Human-readable Japanese copy for every errorCode this platform's workers actually emit
 * (grepped from every recordSyncError call site in services/lambdas -- not a guess at
 * possible future codes). Kept as a small static lookup rather than a backend change,
 * since the raw errorCode/errorMessage the API already returns is all the information
 * there is to translate.
 */
export interface ErrorCodeCopy {
  title: string;
  summary: string;
  cause: string;
  steps: string[];
  /** Which channel's OAuth reconnect link is relevant, if any. */
  reconnectChannel?: "base" | "ebay";
  /** The list says what it means (stock, orders) before why it happened. */
  effectFirst?: true;
  /** Route to send the user to instead of retrying (e.g. a plan/quota limit). */
  actionHref?: string;
  actionLabel?: string;
}

export const ERROR_CODE_LABEL: Record<string, ErrorCodeCopy> = {
  inventory_drift: {
    title: "在庫の数が合っていません",
    summary: "サイトに出ている在庫の数が、このサービスの在庫と違っています。",
    cause: "売れた直後で反映の途中か、BASE か eBay の画面で在庫を直接変えた可能性があります。数が合えば、次の確認でこのお知らせは自動で消えます。",
    steps: [
      "「在庫を記録と照らし合わせる」で、このサービスの在庫が合っているか確かめてください。合っていないときは、出てくるボタンで直せます。",
      "eBay のお知らせのときは、この画面に eBay の今の数が出ます。多く出ているときは、ボタンで正しい数に減らせます。",
      "BASE の画面で在庫を変えたときは、そのままで大丈夫です。しばらくすると、このサービスと eBay に反映されます。",
    ],
  },
  inventory_sync_failed: {
    title: "売れた分の在庫を減らせませんでした",
    summary: "BASE か eBay で売れましたが、このサービスの在庫にはまだ入っていません。二重に売れるおそれがあります。",
    cause: "このサービスの内部で、一時的な問題が起きました。",
    steps: ["自動で何度かやり直します。急ぐときは、もう一方のサイトの画面で在庫を減らしてください。", "何度も続くときは、サポートにご連絡ください。"],
    effectFirst: true,
  },
  ebay_sale_not_linked: {
    title: "このサービスに入っていない商品が、eBay で売れました",
    summary: "BASE にも同じ商品を出しているときは、BASE の在庫が減っていません。",
    cause: "このサービスを使う前から eBay に出していた商品か、eBay の画面で直接出した商品です。つないでいないので、在庫をそろえられず、「注文」の一覧にも出ません。",
    steps: [
      "eBay の画面で注文を確かめて、発送してください。",
      "BASE にも同じ商品を出しているときは、BASE の画面で在庫を減らしてください。",
      "まだ eBay に出ている商品は、「商品」の「すでにeBayにある商品とつなぐ」で BASE の同じ商品とつなぐと、次から自動で在庫をそろえます。",
      "確かめ終わったら、「解決済みにする」を押してください。",
    ],
    actionHref: "/products/link-existing",
    actionLabel: "eBay の商品とつなぐ",
  },
  product_fetch_failed: {
    title: "BASE の商品を読み込めませんでした",
    summary: "BASE に足した商品や直した内容が、まだこのサービスに入っていません。",
    cause: "BASE とのつながりが切れているか、BASE が一時的に答えなかった可能性があります。",
    steps: ["「同期の状況」で、つながっているか確かめてください。", "「つなぎ直しが必要」と出ているときは、「再接続」を押してください。", "つながっているときは、待っていれば自動でもう一度読み込みます。読み込めると、このお知らせは消えます。"],
    reconnectChannel: "base",
    effectFirst: true,
  },
  sales_poll_failed: {
    title: "注文を読み込めませんでした",
    summary: "新しい注文が入っていても、まだこのサービスに出ていないかもしれません。",
    cause: "BASE か eBay とのつながりが切れているか、一時的に答えなかった可能性があります。",
    steps: ["「同期の状況」で、つながっているか確かめてください。", "「つなぎ直しが必要」と出ているときは、「再接続」を押してください。", "急ぐときは、BASE か eBay の画面で注文を見てください。", "つながっているときは、待っていれば自動でもう一度読み込みます。読み込めると、このお知らせは消えます。"],
    effectFirst: true,
  },
  ai_generate_failed: {
    title: "英語の出品文を作れませんでした",
    summary: "この商品は、まだ eBay に出せません。",
    cause: "AI が一時的に使えなかったか、BASE の商品名と説明だけでは文を作れなかった可能性があります。3日間は、間をあけて自動でも試します。",
    steps: ["少し時間をおいて「もう一度試す」を押してください。", "それでもだめなときは、BASE の商品名と説明に、何の商品か(リング、バッグなど)を書き足してください。"],
    effectFirst: true,
  },
  order_record_failed: {
    title: "注文を記録できませんでした",
    summary: "BASE か eBay に入った注文が、このサービスの注文の一覧に出ていません。",
    cause: "このサービスの内部で、一時的な問題が起きました。",
    steps: ["自動で何度かやり直します。記録できると、このお知らせは消えます。", "急ぐときは、BASE か eBay の画面で注文を確かめて発送してください。", "何度も続くときは、サポートにご連絡ください。"],
    effectFirst: true,
  },
  base_product_unread: {
    title: "BASE の商品が1件、読み込めません",
    summary: "BASE に足した、または直した内容が、まだこのサービスに入っていません。ほかの商品は、いつもどおり入っています。",
    cause: "BASE の商品の一覧にはありますが、その商品の中身を BASE が返さなかったか、このサービスに入れられない内容(値段が無いなど)でした。",
    steps: ["待っていれば、自動で読み直します。読み込めると、このお知らせは消えます。", "何日も続くときは、BASE の画面でその商品を開き、商品名と値段を確かめて、もう一度保存してみてください。"],
  },
  base_order_unread: {
    title: "BASE の注文が1件、読み込めません",
    summary: "この注文は「注文」の一覧に出ていません。同じ商品を eBay にも出しているときは、eBay の在庫がまだ減っていないことがあります。",
    cause: "BASE の注文の一覧にはありますが、その注文の中身を BASE が返しませんでした。ほかの注文は、いつもどおり入っています。",
    steps: ["BASE の画面でこの注文を確かめて、発送してください。", "同じ商品を eBay にも出しているときは、eBay の画面で在庫の数を確かめ、多いときは減らしてください。", "1週間のあいだ、自動で読み直します。読み込めると、このお知らせは消えます。", "確かめ終わったら、「解決済みにする」を押してください。"],
  },
  inventory_diff_check_failed: {
    title: "在庫の確かめができませんでした",
    summary: "BASE と eBay の在庫が合っているかを、確かめられませんでした。在庫の数は変えていません。",
    cause: "BASE か eBay が一時的に答えなかった可能性があります。",
    steps: ["待っていれば、次の確認で自動でもう一度確かめます。", "何度も続くときは、サポートにご連絡ください。"],
    effectFirst: true,
  },
  ai_quota_exceeded: {
    title: "今月の AI の回数を使い切りました",
    summary: "英語の出品文を、新しく作れません。",
    cause: "プランで使える、1か月の AI の回数を使い切りました。",
    steps: ["来月になると、また使えます。すぐに使いたいときは、プランを変えられます。", "すでに出ている商品の在庫や注文は、これまでどおり動きます。"],
    actionHref: "/billing",
    actionLabel: "プランを見る",
  },
  possible_double_sale: {
    title: "在庫より多く売れました",
    summary: "在庫が足りなくなった後に、同じ商品の注文が入りました。送る品が足りない注文があります。",
    cause:
      "多くは、片方で売れてから、もう一方のサイトの在庫を減らすまでの短い間に、両方で買われたためです。在庫が二重に引かれることはありませんが、入った注文はこのサービスからは取り消せません。",
    steps: [...DOUBLE_SALE_STEPS],
  },
  ebay_cancel_requested: {
    title: "eBay でキャンセルの申し出があります",
    summary: "買い手が eBay で注文のキャンセルを申し出ています。まだ発送しないでください。",
    cause: "eBay では、発送前なら買い手がキャンセルを申し出ることができます。受けるか断るかは出品者が eBay で決めます。",
    steps: [
      "eBay のセラーハブを開き、注文 → キャンセルの申し出を確認します。",
      "受ける場合は、eBay の画面でキャンセルを承認します。",
      "次の確認(15分ごと)で、このサービスでも注文が「キャンセル」になります。商品が手元にあれば、注文を開いて「在庫を戻す」を押してください。",
      "断る場合は、eBay の画面で理由を選んで断り、いつもどおり発送します。このお知らせは自動で消えます。",
    ],
  },
  product_quota_exceeded: {
    title: "商品の数がプランの上限になりました",
    summary: "上限を超えた BASE の商品は、このサービスに入っていません。すでに入っている商品は、これまでどおり動きます。",
    cause: "プランで扱える商品の数に達しました。",
    steps: [
      "「取り込む商品を選ぶ」で、入っていない商品を確かめて、先に入れたいものを選んでください。",
      "売り切れた商品をアーカイブすると枠が空き、次の確認(15分ごと)で入ります。扱える数を増やすときは「プラン・各種設定」で確かめてください。",
      "枠が空くか、入っていない商品が全部入ると、このお知らせは自動で消えます。",
    ],
    actionHref: "/products/select/",
    actionLabel: "取り込む商品を選ぶ",
  },
  ebay_seller_setup_required: {
    title: "eBay の販売者登録が終わっていません",
    summary: "eBay に出品を断られました。商品に問題はありません。",
    cause:
      "eBay の販売者登録(本人確認や、売上の受け取り口座)が終わっていないか、アカウントに制限がかかっている可能性があります。売上を受け取る Payoneer の本人確認が残っていることもあります。つなぎ直しても直りません。",
    steps: [
      "eBay の「Seller Hub」の「Payments」で、本人確認や受け取り口座に残っている項目がないか確かめてください。",
      "すべて終わっていても、eBay に反映されるまで時間がかかることがあります。",
      "eBay からのメールに、アカウントの制限のお知らせがないかも確かめてください。",
      "終わったら、商品のページでもう一度承認してください。すでに出ている商品は、値段か在庫が変わったときに送り直します。",
    ],
  },
  base_item_hold: {
    title: "この商品は、今のままでは eBay に出せません",
    summary: "BASE の商品を確かめた結果、eBay への出品を止めました。",
    cause: "サイズや色などの種類がある商品か、BASE に商品が見つからないか、BASE とのつながりが切れています。どれに当たるかは、上に書いてあります。",
    steps: [
      "種類がある商品は、eBay に出したい種類だけを BASE で別の商品として登録すると出せます。",
      "BASE とのつながりが切れているときは、つなぎ直してから、もう一度承認してください。",
    ],
  },
  ebay_condition_not_allowed: {
    title: "選んだ「商品の状態」が、eBay のこのカテゴリでは使えません",
    summary: "eBay に断られる前に、出品を止めました。",
    cause: "eBay で選べる商品の状態は、カテゴリごとに決まっています。今の状態は、この商品のカテゴリにはありません。",
    steps: ["商品のページで承認（または「eBay にもう一度出す」）を押すと、使える状態が並びます。実物にいちばん近いものを選んでください。", "選び直したら、もう一度承認してください。"],
  },
  ebay_listing_setup_missing: {
    title: "eBay に出すための設定が終わっていません",
    summary: "eBay に断られる前に、出品を止めました。",
    cause: "eBay は、発送元の住所と、送料・返品・支払いの設定がない出品を受け付けません。eBay のアカウントをつなぎ替えたときも、もう一度選ぶ必要があります。",
    steps: ["「BASE・eBayの接続」を開いて、「送料・返品・支払いの設定」と「発送元の住所」を決めてください。", "終わったら、商品をもう一度承認してください。"],
    actionHref: "/onboarding",
    actionLabel: "設定を開く",
  },
  ebay_listing_fee_hold: {
    title: "eBay の出品手数料がかかるため、出品を止めました",
    summary: "まだ eBay には出ていません。手数料もかかっていません。",
    cause: "この商品を出すと、いつもの出品手数料（1件 $0.35 まで）より高い手数料がかかると eBay が答えました。カテゴリによって手数料が違います。",
    steps: ["商品のページに出ている金額を確かめてください。eBay からお店の eBay アカウントに請求され、売れなくても返金されません。", "その金額でよければ、もう一度承認してください。出さないときは、そのままで大丈夫です。"],
  },
  ebay_listing_on_hold: {
    title: "eBay が出品を一時的に止めています",
    summary: "買い手から見えず、買うこともできません。",
    cause: "eBay が、規約に合わないところがあると判断しました。直さないままにすると、eBay が出品を終了させます。",
    steps: [
      "eBay のメッセージかセラーハブで、止められた理由と直し方を確かめてください。",
      "英語のタイトル・説明や写真は、このサービスの商品のページから直せます。",
      "eBay が出品を元に戻すと、このお知らせは1日以内に自動で消えます。",
    ],
  },
  ebay_price_changed: {
    title: "eBay の価格が、このサービスの記録と違います",
    summary: "eBay では、このサービスから送った価格と違う価格で売られています。安くなっていると、赤字で売れるおそれがあります。",
    cause: "eBay の側か、ほかの出品ツールで価格が変わった可能性があります。どちらの価格が正しいか分からないので、このサービスは eBay の価格を変えていません。",
    steps: [
      "商品のページの「eBay価格と見込み利益」で、元の価格に戻すか、eBay の価格に合わせるかを選んでください。",
      "eBay の価格のままにしておくと、次に商品の説明や写真を送るときに、このサービスの価格に戻ることがあります。",
    ],
  },
  ebay_listing_ended: {
    title: "eBay の出品が終了しています",
    summary: "在庫はありますが、eBay では売られていません。",
    cause: "eBay の画面で出品を終了したか、eBay が出品を終了させました。どちらかは、上に書いてあります。このサービスから自動で出し直すことはありません。",
    steps: [
      "もう一度売るときは、商品のページの「eBay にもう一度出す」を押してください。",
      "eBay が終了させたときは、先に eBay からのお知らせで理由を確かめ、直してから出し直してください。",
      "売るのをやめたときは、「解決済みにする」を押してください。",
    ],
  },
  base_variations_live: {
    title: "eBay に出ている商品に、BASE でサイズや色が付きました",
    summary: "eBay では1つの商品のままなので、買い手は種類を選べません。売り切れた種類が売れてしまうおそれがあります。",
    cause: "eBay に出したあとで、BASE の商品に種類(サイズや色など)が付きました。このサービスは、種類を選べる形で eBay に出すことにまだ対応していません。eBay の出品は自動では止めていません。",
    steps: [
      "eBay で売り続けるときは、BASE の商品を種類なしに戻し、ほかの種類は BASE で別の商品として登録してください。",
      "eBay で売るのをやめるときは、eBay のセラーハブで出品を終了し、このお知らせを「解決済みにする」で消してください。終了したことは、1日以内にこのサービスにも反映されます。",
      "BASE の種類がなくなると、このお知らせは次の取り込みで自動で消えます。",
    ],
  },
  base_item_hidden_live: {
    title: "BASE で非公開にした商品が、eBay ではまだ売られています",
    summary: "BASE で売るのをやめた商品なら、eBay で売れると用意できない注文になります。",
    cause: "BASE で商品を非公開にしても、eBay の出品はそのまま残ります。eBay だけで売るお店もあるので、自動では止めていません。",
    steps: [
      "もう売らないときは、eBay のセラーハブで出品を終了してください。終了したことは、1日以内にこのサービスにも反映されます。",
      "eBay だけで売り続けるときは、「解決済みにする」を押してください。もう一度は知らせません。",
      "BASE で公開に戻すと、このお知らせは次の取り込みで自動で消えます。",
    ],
  },
  base_item_deleted_live: {
    title: "BASE のお店にない商品が、eBay ではまだ売られています",
    summary: "手元にない商品なら、eBay で売れると用意できない注文になります。在庫の数も、BASE とそろえられません。",
    cause: "BASE で商品を削除したか、BASE の別のお店につなぎ替えた可能性があります。eBay の出品は自動では止めていません。",
    steps: [
      "もう売らないときは、eBay のセラーハブで出品を終了してください。終了したことは、1日以内にこのサービスにも反映され、このお知らせも消えます。",
      "売り続けるときは、商品のページで在庫の数を確かめて直し（eBay に送ります）、「解決済みにする」を押してください。もう一度は知らせません。",
    ],
  },
  ebay_images_too_small: {
    title: "写真が小さすぎて eBay に載せられません",
    summary: "使える大きさの写真が1枚も無いため、出品を止めました。",
    cause: "eBay は、長い辺が500ピクセル以上の写真を求めています。",
    steps: ["商品のページの「写真を足す」で、大きい写真(推奨1280×1280)を足してください。小さい写真は「写真の並べ替え・削除」で外せます。", "足したあと、もう一度承認してください。"],
  },
  price_guard_hold: {
    title: "赤字を防ぐため、価格を決められません",
    summary: "利益が出ると確かめられないため、eBay の価格を送っていません。",
    cause: "利益の設定、仕入れの値段、海外への送料のどれかが足りないか、最新の為替を読めませんでした。",
    steps: ["価格設定で、足りない項目を入れてください。", "まだ eBay に出ていない商品は、入れたあとにもう一度承認してください。"],
    actionHref: "/billing/?tab=pricing",
    actionLabel: "価格設定を開く",
  },
  price_swing_hold: {
    title: "BASE の価格が大きく変わったので、eBay の価格を止めています",
    summary: "eBay には前の価格のまま出ています。在庫や商品の説明は、いつもどおり送っています。",
    cause: "BASE の価格が、前に送ったときより5割以上変わりました。打ち間違いのまま売れてしまわないように、価格だけ止めています。",
    steps: [
      "BASE の価格が正しいか確かめてください。間違っていたら、BASE で直すと、このお知らせは自動で消えます。",
      "正しいときは、商品のページの「eBay価格と見込み利益」で、eBay の価格を決めてください。決めると送ります。",
    ],
  },
  price_below_floor: {
    title: "今の価格では赤字になるおそれがあります",
    summary: "eBay の価格が、利益が出る一番低い価格を下回っています。",
    cause: "自動の値上げでは直せませんでした。1回の上げ幅の上限では足りないか、BASE の価格が大きく変わったため、お店の確認を待っています。",
    steps: ["商品のページで、eBay の価格を見直してください。", "仕入れの値段や送料が正しいかも確かめてください。"],
    actionHref: "/billing/?tab=pricing",
    actionLabel: "価格設定を開く",
  },
  auto_publish_failed: {
    title: "自動出品の判定に失敗しました",
    summary: "英語の出品文はできましたが、自動で出品してよいかを確かめられませんでした。",
    cause: "このサービスの内部で問題が起きました。eBay には出品していません。",
    steps: ["商品のページで英語の文を確かめて、「承認」を押すと出品できます。", "何度も続くときは、サポートにご連絡ください。"],
  },
  ai_free_pool_spent: {
    title: "今日の AI の無料枠を使い切りました",
    summary: "英語の出品文づくりを、いったん止めています。",
    cause: "このサービス全体で使える、1日の AI の無料枠を使い切りました。",
    steps: ["何もしなくて大丈夫です。枠が戻ると、自動で続きを作ります。"],
  },
  ebay_publish_failed: {
    title: "eBay に出せませんでした",
    summary: "この商品は、まだ eBay に出ていません。",
    cause: "eBay が内容を受け付けなかったか、一時的に答えませんでした。",
    steps: ["上の理由に書いてあるところを直してください。", "商品のページで、もう一度承認してください。", "何度も続くときは、サポートにご連絡ください。"],
  },
  ebay_update_failed: {
    title: "eBay の出品を直せませんでした",
    summary: "eBay には、前の内容のまま出ています。",
    cause: "eBay が変更を受け付けなかったか、一時的に答えませんでした。",
    steps: ["上の理由に直すところが書いてあるときは、先に直してください。", "直したあとや、一時的に答えなかっただけのときは、「もう一度試す」を押してください。", "値段と在庫が eBay でいくつになっているかも確かめてください。", "何度も続くときは、サポートにご連絡ください。"],
  },
  ebay_sync_quota_exceeded: {
    title: "今月の eBay への送信回数を使い切りました",
    summary: "新しい出品と、値段や説明の変更を eBay に送れません。在庫の数は、使い切ったあとも送っています。",
    cause: "プランで使える、1か月の送信回数を使い切りました。",
    steps: ["来月になると、また使えます。すぐに使いたいときは、プランを変えられます。", "すでに eBay に出ている商品は、そのまま売られています。"],
    actionHref: "/billing",
    actionLabel: "プランを見る",
  },
  ebay_tracking_sync_failed: {
    title: "追跡番号を eBay に送れませんでした",
    summary: "eBay では、まだ発送していないことになっています。",
    cause: "追跡番号か運送会社を eBay が受け付けなかったか、eBay が一時的に応答しませんでした。注文自体は発送済みとして記録されています。",
    steps: ["「注文」でこの注文を開き、追跡番号と運送会社を確かめて「eBay に送る」を押してください。", "番号が正しいときは、下の「もう一度試す」でも送り直せます。同じ荷物が二重に登録されることはありません。"],
    effectFirst: true,
  },
  shipping_notice_email_failed: {
    title: "発送のお知らせメールを送れませんでした",
    summary: "BASE の購入者に、発送したことがまだ伝わっていません。",
    cause: "メールの送り先が受け付けなかったか、一時的に送れませんでした。自動では送り直しません。",
    steps: ["BASE の管理画面から、購入者に発送したことを伝えてください。", "何度も続くときは、サポートにご連絡ください。"],
  },
  product_fetch_dispatch_failed: {
    title: "BASE の変更を eBay に回せませんでした",
    summary: "BASE の商品は読み込めましたが、英語の文づくりか eBay への反映が始まっていません。",
    cause: "このサービスの内部で、一時的な問題が起きました。",
    steps: ["「もう一度試す」を押してください。", "何度も続くときは、サポートにご連絡ください。"],
    effectFirst: true,
  },
  channel_inventory_push_failed: {
    title: "もう一方のサイトの在庫を減らせませんでした",
    summary: "片方で売れましたが、もう一方のサイトにはまだ在庫が残っています。二重に売れるおそれがあります。",
    cause: "BASE か eBay とのつながりが切れているか、一時的に受け付けられなかった可能性があります。",
    steps: ["「もう一度試す」を押してください。", "急ぐときは、もう一方のサイトの画面で在庫を0にしてください。", "「BASE・eBayの接続」で、つながっているか確かめてください。"],
    effectFirst: true,
  },
  offboarding_delist_failed: {
    title: "解約の途中で、出品を取り下げられませんでした",
    summary: "このサービスから出した商品が、まだサイトに出ているかもしれません。",
    cause: "つながりが切れているか、サイトが一時的に受け付けられなかった可能性があります。",
    steps: ["サイトの画面で、出品が残っていないか確かめてください。残っているときは、そこで取り下げてください。", "何度も続くときは、サポートにご連絡ください。"],
  },
  ebay_account_deletion_failed: {
    title: "eBay のつながりの情報を消せませんでした",
    summary: "eBay からアカウント削除の知らせが届きましたが、消す処理が途中で止まりました。",
    cause: "このサービスの内部で、一時的な問題が起きました。",
    steps: ["待っていれば自動でもう一度行います。", "何度も続くときは、サポートにご連絡ください。"],
  },
};

/** What the list says under the title: this failure's own reason, unless its effect (stock, orders) matters more. */
export function errorLine(e: Pick<SyncError, "errorCode" | "channel" | "errorMessage">): string {
  const copy = ERROR_CODE_LABEL[e.errorCode];
  if (!copy) return "理由の説明がまだありません。押すと詳しく見られます。";
  return (copy.effectFirst ? null : errorReason(e)) ?? copy.summary;
}

export const DOUBLE_SALE = "possible_double_sale";
const SITE_NAME: Record<string, string> = { base: "BASE", ebay: "eBay", shopify: "Shopify" };

export function siteName(channel: string): string {
  return SITE_NAME[channel] ?? channel;
}

/** What the API adds to an error: its product, and how often the same thing happened while open. */
export type ListedSyncError = SyncError & { productTitle: string | null; times: number; firstAt: string | Date; canRetry: boolean };

/** BASE answers a lost login with 400 and these words (loginRefused in @ai-ec/core). */
const BASE_LOGIN_LOST = /^BASE API error (?:401|400: .*"error_description"\s*:\s*"[^"]*(?:アクセストークン|リフレッシュトークン|ユーザーが存在しません))/;

const JAPANESE = /[ぁ-んァ-ヴ一-龠]/;

/**
 * The reason of this one failure, when it says more than the general explanation: this service's
 * own words (written in Japanese), or eBay's answer when it is one we can put in Japanese.
 */
export function errorReason(e: Pick<SyncError, "channel" | "errorMessage">): string | null {
  // A site's raw answer can carry the listing's own Japanese text, so it is told apart first.
  if (/API error \d{3}/.test(e.errorMessage)) return e.channel === "ebay" ? ebayReasonJa(e.errorMessage) : BASE_LOGIN_LOST.test(e.errorMessage) ? "BASE とのつながりが切れています。BASE をつなぎ直してください。" : null;
  if (JAPANESE.test(e.errorMessage)) return e.errorMessage;
  return e.channel === "ebay" ? ebayReasonJa(e.errorMessage) : null;
}

/** For a double sale, which order came second: the one with no stock left for it. */
export function laterOrderText(e: Pick<SyncError, "errorCode" | "channel" | "payload">): string | null {
  if (e.errorCode !== DOUBLE_SALE || !e.channel) return null;
  const orderId = typeof e.payload?.externalOrderId === "string" ? e.payload.externalOrderId : null;
  const name = siteName(e.channel);
  const { quantitySold: ordered, short } = e.payload ?? {};
  const missing = typeof ordered === "number" && typeof short === "number" && short < ordered ? `(${ordered}個の注文に対して、${short}個足りません)` : "";
  return `後から入った注文: ${name}${orderId ? ` の注文 ${orderId}` : ""}${missing}`;
}
