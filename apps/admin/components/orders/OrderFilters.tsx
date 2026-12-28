import { Select } from "@/components/ui/Select";
import { ORDER_STATUS_LABEL } from "@/lib/order-copy";

export interface OrderFilterValues {
  from: string;
  to: string;
  channel: string;
  status: string;
  profitStatus: string;
}

/** What narrows the order list. The search box is separate: it stays in sight on a phone. */
export function OrderFilters({ values, onChange, onClear }: { values: OrderFilterValues; onChange: (next: Partial<OrderFilterValues>) => void; onClear: () => void }) {
  return (
    <>
      <div className="draft-date-range">
        <input type="date" aria-label="この日から" value={values.from} onChange={(e) => onChange({ from: e.target.value })} max={values.to} />〜
        <input type="date" aria-label="この日まで" value={values.to} onChange={(e) => onChange({ to: e.target.value })} min={values.from} />
      </div>
      <Select label="状態" value={values.status} onChange={(status) => onChange({ status })}>
        <option value="all">すべての状態</option>
        <option value="UNSHIPPED">これから発送</option>
        <option value="RESTOCK">在庫に戻すか決める</option>
        {Object.entries(ORDER_STATUS_LABEL).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <Select label="売れた場所" value={values.channel} onChange={(channel) => onChange({ channel })}>
        <option value="all">BASE と eBay</option>
        <option value="base">BASE</option>
        <option value="ebay">eBay</option>
      </Select>
      <Select label="利益" value={values.profitStatus} onChange={(profitStatus) => onChange({ profitStatus })}>
        <option value="all">すべて</option>
        <option value="finalized">確定済み</option>
        <option value="unfinalized">まだ確定していない</option>
        <option value="below_average">利益率が低い</option>
        <option value="cost_missing">仕入れ値が未入力</option>
      </Select>
      <button type="button" className="secondary" onClick={onClear}>
        元に戻す
      </button>
    </>
  );
}
