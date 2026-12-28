import type { BusinessNumbers } from "@ai-ec/core";

const yen = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;
const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
const people = (n: number) => `${n.toLocaleString("ja-JP")}件`;

/** 会員数と売上 (operator only): what the daily count can say, and why when it cannot yet. */
export function BusinessNumbersPanel({ numbers: n }: { numbers: BusinessNumbers | null }) {
  const rows: Array<{ label: string; value: string | null; note: string }> = n
    ? [
        { label: "契約中", value: people(n.paying), note: `ほかに支払い失敗 ${people(n.pastDue)}` },
        { label: "無料体験中", value: people(n.trialing), note: `30日間の新しい登録 ${people(n.signups30d)}` },
        {
          label: "有料になった割合",
          value: n.conversionRate === null ? null : percent(n.conversionRate),
          note:
            n.conversionRate === null
              ? "無料体験の期間が終わったお店が、まだありません"
              : `体験の期間が終わった ${people(n.finishedTrials)}のうち ${people(n.converted)}が契約`,
        },
        {
          label: "30日間の解約率",
          value: n.churnRate30d === null ? null : percent(n.churnRate30d),
          note: n.contracts30dAgo
            ? n.contracts30dAgo.count === 0
              ? "30日前は、契約が0件でした"
              : `30日前の契約 ${people(n.contracts30dAgo.count)}、この30日の解約 ${people(n.cancels30d)}`
            : `30日前の記録がまだありません(この30日の解約 ${people(n.cancels30d)})`,
        },
        {
          label: "毎月の売上(MRR)",
          value: n.mrrJpy === null ? null : yen(n.mrrJpy),
          note: n.mrrJpy === null ? "この日は Stripe を読めませんでした" : `Stripe で請求中の契約 ${people(n.chargedContracts ?? 0)}の合計`,
        },
        { label: "1年分にすると(ARR)", value: n.arrJpy === null ? null : yen(n.arrJpy), note: "毎月の売上の12倍" },
        { label: "1契約あたりの月の売上(ARPU)", value: n.arpuJpy === null ? null : yen(n.arpuJpy), note: "毎月の売上 ÷ 請求中の契約" },
        {
          label: "1契約から見込める売上(LTV)",
          value: n.lifetimeSalesJpy === null ? null : yen(n.lifetimeSalesJpy),
          note: n.lifetimeSalesJpy === null ? "解約が出て、解約率が分かると計算できます" : "1契約の月の売上 ÷ 解約率。費用は引いていません",
        },
      ]
    : [];
  return (
    <div className="table-wrapper" style={{ marginBottom: "1.5rem", padding: "1rem" }}>
      <h2 style={{ marginTop: 0 }}>会員数と売上</h2>
      {!n ? (
        <p className="page-lead">まだ記録がありません。1日1回の自動の処理が、次に動いたときから記録します。</p>
      ) : (
        <>
          <p className="page-lead">{n.takenOn} の記録です。1日1回、自動で数えます。</p>
          <table>
            <thead>
              <tr>
                <th>項目</th>
                <th>数字</th>
                <th>中身</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{r.value ?? "まだ不明"}</td>
                  <td>{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
