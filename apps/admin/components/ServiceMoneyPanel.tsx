"use client";

import type { CustomerSign, ServiceEconomics } from "@ai-ec/core";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { ApiError, apiGet } from "@/lib/api-client";
import { planLabel } from "@/lib/format";

export interface ServiceMoney extends ServiceEconomics {
  /** How many customers there are, however many rows are sent. */
  customersTotal: number;
  capacity: { standardSlots: number; freeSlots: number } | null;
}

const yen = (n: number) => `${n < 0 ? "−" : ""}¥${Math.abs(Math.round(n)).toLocaleString("ja-JP")}`;
const percent = (n: number) => `${Math.round(n * 100)}%`;

const SIGN: Record<CustomerSign, string> = {
  loss: "赤字",
  ai_budget: "AIの費用が上限に近い",
  allowance: "利用枠の9割を使用",
  pace: "使うのが速い",
  same_shop: "同じ BASE のお店が別の契約にもある",
  past_due: "支払い失敗",
};

/** Whether the service keeps the part it aims for; unknown while nobody pays. */
function Margin({ margin, target }: { margin: number | null; target: number }) {
  if (margin === null) return <>まだ不明</>;
  return <span className={margin >= target ? "badge ok" : "badge error"}>{(margin * 100).toFixed(1)}%</span>;
}

const COLUMNS = ["契約", "売上(税抜き)", "費用", "残り", "利益率"];

/** A row of the table; on a phone its own box, each number with the name of its column. */
function MoneyRow({ name, cells, total }: { name: string; cells: ReactNode[]; total?: boolean }) {
  return (
    <tr className={total ? "ops-money-total" : undefined}>
      <th scope="row">{name}</th>
      {cells.map((cell, i) => (
        <td key={COLUMNS[i]} data-label={COLUMNS[i]}>
          {cell}
        </td>
      ))}
    </tr>
  );
}

/** 売上・費用・利益 (operator only): each plan, each shop and the whole service, this month so far. */
export function ServiceMoneyPanel() {
  const [data, setData] = useState<ServiceMoney | null>(null);
  const [state, setState] = useState<"loading" | "failed" | "forbidden" | "ok">("loading");

  const load = useCallback(async () => {
    setState("loading");
    try {
      setData(await apiGet<ServiceMoney>("/admin/ops/money"));
      setState("ok");
    } catch (err) {
      setState(err instanceof ApiError && err.status === 403 ? "forbidden" : "failed");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (state === "forbidden") return null;
  return (
    <div className="table-wrapper ops-money">
      <h2>売上・費用・利益(今月ここまで)</h2>
      {state === "loading" ? (
        <SkeletonRows count={3} />
      ) : state === "failed" || !data ? (
        <LoadFailed onRetry={() => void load()} />
      ) : (
        <>
          <p className="page-lead">
            売上は契約の1か月分、費用は今月ここまでに使った分です。AI の費用は記録した実額、Stripe の手数料と写真の通信費は計算した額です(消費税ぶんは売上から引いています)。月の初めは費用がまだ少ないため、利益率が高く見えます。
          </p>
          <table className="ops-money-plans">
            <thead>
              <tr>
                {["プラン", ...COLUMNS].map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.plans.map((p) => (
                <MoneyRow
                  key={p.plan}
                  name={planLabel(p.plan)}
                  cells={[`${p.customers}件`, yen(p.incomeJpy), yen(p.costJpy), yen(p.profitJpy), <Margin key="m" margin={p.margin} target={data.targetMargin} />]}
                />
              ))}
              <MoneyRow name="お金を払っていないお店" cells={[`${data.unpaid.customers}件`, yen(0), yen(data.unpaid.costJpy), yen(-data.unpaid.costJpy), "—"]} />
              <MoneyRow name="サーバー代" cells={["—", "—", yen(data.serversJpy), yen(-data.serversJpy), "—"]} />
              <MoneyRow
                total
                name="サービス全体"
                cells={[
                  `${data.total.customers}件`,
                  yen(data.total.incomeJpy),
                  yen(data.total.costJpy),
                  yen(data.total.profitJpy),
                  <Margin key="m" margin={data.total.margin} target={data.targetMargin} />,
                ]}
              />
            </tbody>
          </table>
          <p className="page-lead">
            目標の利益率は{percent(data.targetMargin)}以上です。
            {data.capacity && `いまのサーバーで、あとスタンダード${data.capacity.standardSlots}社(またはフリー${data.capacity.freeSlots}社)を、上限まで使っても受け入れられます。`}
          </p>

          <h3>お店ごと</h3>
          <p className="page-lead">
            気になる点のあるお店から並べています。
            {data.customersTotal > data.customers.length && `${data.customersTotal}件のうち、先頭の${data.customers.length}件です。`}
          </p>
          <ul className="ops-money-shops">
            {data.customers.map((c) => (
              <li key={c.id}>
                <div className="ops-money-shop-head">
                  <strong>{c.name}</strong>
                  <span>
                    {planLabel(c.plan)}
                    {!c.paying && "・支払いなし"}
                  </span>
                  {c.signs.map((s) => (
                    <span key={s} className={s === "loss" ? "badge error" : "badge warn"}>
                      {SIGN[s]}
                      {s === "same_shop" && `(${c.sameShopAs.join("、")})`}
                    </span>
                  ))}
                </div>
                <div>
                  売上 {yen(c.incomeJpy)} − 費用 {yen(c.costJpy)} = {yen(c.profitJpy)}
                </div>
                <div className="page-lead">
                  商品 {percent(c.allowances.products.share)}・AI {percent(c.allowances.ai.share)}(費用 {yen(c.allowances.aiCost.used)} / {yen(c.allowances.aiCost.limit)})・eBay への送信{" "}
                  {percent(c.allowances.ebay.share)}・写真 {percent(c.allowances.photos.share)}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
