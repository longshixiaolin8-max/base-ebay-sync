import Link from "next/link";
import { PublicDocument } from "@/components/PublicDocument";
import { LEGAL_INFO } from "@/lib/legal-config";
import { SUPPORT_FAQ } from "@/lib/support-faq";

export default function SupportPage() {
  return (
    <PublicDocument title="サポート">
      <h2>よくある質問</h2>
      <div className="support-faq">
        {SUPPORT_FAQ.map((faq) => (
          <details key={faq.question}>
            <summary>{faq.question}</summary>
            {faq.answer.map((text) => <p key={text}>{text}</p>)}
            {faq.link && <p><Link href={faq.link.href}>{faq.link.label}</Link></p>}
          </details>
        ))}
      </div>

      <h2>メールで問い合わせる</h2>
      <p>
        {LEGAL_INFO.email ? <a href={"mailto:" + LEGAL_INFO.email}>{LEGAL_INFO.email}</a> : "連絡先は準備中です。"}
      </p>
      <p>次のことを書いていただくと、早くお答えできます。</p>
      <ul>
        <li>登録したメールアドレス</li>
        <li>困っている商品の名前と、開いていた画面</li>
        <li>出ていた文(「同期エラー」に出ているときは、その画面の写真)</li>
      </ul>
      <p>パスワード、ログインの6桁のコード、カードの番号は書かないでください。こちらからお聞きすることもありません。</p>
    </PublicDocument>
  );
}
