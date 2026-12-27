"use client";

const EBAY_US = "https://export.ebay.com/jp/policies/shipping-policy-for-packages-from-japan-and-korea-to-the-united-states/";
const JETRO = "https://www.jetro.go.jp/world/us_tariff/";

/** The duty a seller pays in advance on a sale to the United States. Blank: not in the price, and said so. */
export function UsDutyField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div>
      <label className="settings-field">
        アメリカの関税（%・任意）
        <input type="text" inputMode="decimal" maxLength={8} value={value} placeholder="例: 12.5" onChange={(e) => onChange(e.target.value)} />
      </label>
      <p className="inventory-detail-hint">
        日本からアメリカへ送る $2,500 未満の商品は、出品者が関税を先に払う決まりです（<a href={EBAY_US} target="_blank" rel="noreferrer">eBay の案内</a>）。
        入れると、その分を eBay の価格に足します。アメリカ以外に売れたときは、その分多く残ります。
      </p>
      <p className="inventory-detail-hint">
        日本で作られた商品は、2026年8月の資料では原則12.5%です。中国など、ほかの国で作られた商品は違います。よく変わるので、
        <a href={JETRO} target="_blank" rel="noreferrer">ジェトロの案内</a>で確かめてください。配送会社の関税の手数料は、海外送料に足してください。
      </p>
      {value.trim() === "" && (
        <p className="inventory-detail-hint" role="status">
          いまは空欄なので、価格に入れていません。アメリカに売れると、関税の分だけ手元に残るお金が減ります。
        </p>
      )}
    </div>
  );
}
