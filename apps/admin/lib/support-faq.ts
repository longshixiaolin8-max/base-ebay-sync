/**
 * What sellers ask most, answered on 「サポート」 before they write a mail. Only what the
 * service does today, with no promise of a time it cannot keep. Names in 「」 are the names
 * on the screens (screen-names.test.ts checks them).
 */
export interface Faq {
  question: string;
  answer: string[];
  link?: { label: string; href: string };
}

export const SUPPORT_FAQ: Faq[] = [
  {
    question: "BASE に足した商品が、このサービスに出てきません",
    answer: [
      "BASE の商品は、およそ15分ごとに見に行きます。少し待ってから、「商品」を開き直してください。",
      "待っても出ないときは、「BASE・eBayの接続」で BASE がつながっているか確かめてください。切れているときは、つなぎ直すと読み込みます。",
      "プランで使える商品の数がいっぱいのときも、新しい商品は入りません。使っている数は「プラン・各種設定」で見られます。",
    ],
    link: { label: "BASE・eBayの接続を開く", href: "/onboarding" },
  },
  {
    question: "承認したのに、eBay に出ません",
    answer: [
      "eBay が出品を断ると、「商品」の一覧で「直す必要あり」になります。理由と直し方は「同期エラー」に出ます。直したら、もう一度承認してください。",
      "はじめて出すときは、eBay の販売者登録と、売上を受け取る Payoneer(ペイオニア)の確認が終わっていないと、eBay が出品を止めます。この手続きは eBay の画面で行います。",
    ],
    link: { label: "同期エラーを開く", href: "/sync-errors" },
  },
  {
    question: "片方で売れたら、もう片方の在庫はどうなりますか",
    answer: [
      "BASE と eBay の注文を数分おきに見に行き、売れた分だけ、もう片方の在庫も減らします。手で直す必要はありません。",
      "在庫が1つの商品が、減らす前に両方で売れてしまうことが、まれにあります。そのときは「同期エラー」でお知らせします。",
    ],
  },
  {
    question: "eBay で売れたあと、何をすればよいですか",
    answer: ["「注文」で送り先を確かめて、商品を発送してください。発送済みにするときに追跡番号を入れると、eBay にも自動で送ります。"],
    link: { label: "注文を開く", href: "/orders" },
  },
  {
    question: "eBay の値段は、どう決まりますか",
    answer: ["「プラン・各種設定」の「価格設定」で決めたとおりに、BASE の値段から計算します。商品ごとの値段は、商品のページで確かめられます。"],
    link: { label: "価格設定を開く", href: "/billing?tab=pricing" },
  },
  {
    question: "スマホを替えて、ログインのコードが出なくなりました",
    answer: ["ご自身では設定し直せません。登録したメールアドレスから、下の連絡先にメールをください。ご本人と確かめてから、つなぎ直します。"],
  },
  {
    question: "解約したいです",
    answer: [
      "「プラン・各種設定」の「プラン」で「契約を解約」を押してください。次の更新日までは、そのまま使えます。",
      "終わったあと、このサービスから eBay に出した商品は順に取り下げます。BASE のお店と商品はそのままです。",
    ],
    link: { label: "プランを開く", href: "/billing" },
  },
];
