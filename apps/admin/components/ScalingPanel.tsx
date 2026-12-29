"use client";

import type { BusinessNumbers, ScalingDecision, ScalingPolicy, TreasuryPosition, UpgradeOption } from "@ai-ec/core";
import { useEffect, useState } from "react";
import { apiErrorText, ApiError, apiGet, apiPatch } from "@/lib/api-client";
import { useToast } from "@/components/Toast";
import { BusinessNumbersPanel } from "@/components/BusinessNumbersPanel";

interface Snapshot {
  takenOn: string;
  readings: unknown;
  /** The money as it was that day; not in records from before it was kept. */
  decision: ScalingDecision & { treasury?: TreasuryPosition };
}

interface ScalingView {
  policy: ScalingPolicy;
  latest: Snapshot | null;
  /** Absent from an older API; null until the daily job has counted members once. */
  business?: BusinessNumbers | null;
  serviceState: { serviceMode: "normal" | "protect"; signupsOpen: boolean; reason: string | null };
  upgradeOptions: UpgradeOption[];
}

const RESOURCE_LABEL: Record<string, string> = { dbStorage: "DB容量", aiCost: "AI費用(月)", jobsPerDay: "ジョブ数(日)" };
const ACTION_LABEL: Record<string, string> = {
  none: "対応不要",
  prepare: "準備(70%超)",
  request_approval: "有料化の承認待ち",
  auto_upgrade: "事前承認の範囲で有料化可",
  insufficient_funds: "資金不足(有料化できません)",
};

const yen = (n: number) => `${n < 0 ? "−" : ""}¥${Math.abs(Math.round(n)).toLocaleString("ja-JP")}`;

/** V14.1 収益連動型自動スケーリング (operator only). Shows the governor's latest decision and
 *  lets the operator record what the APIs can't see: the approved budget, the bank balance
 *  and which paid tiers are in use. Saving here never buys anything. */
export function ScalingPanel() {
  const { notify } = useToast();
  const [view, setView] = useState<ScalingView | null>(null);
  const [form, setForm] = useState<ScalingPolicy | null>(null);
  const [saving, setSaving] = useState(false);

  async function load() {
    try {
      const res = await apiGet<ScalingView>("/admin/ops/scaling");
      setView(res);
      setForm(res.policy);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 403)) notify(`スケーリング情報を読み込めませんでした: ${apiErrorText(err)}`);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      await apiPatch("/admin/ops/scaling-policy", form);
      notify("スケーリング方針を保存しました。", "success");
      await load();
    } catch (err) {
      notify(`保存に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setSaving(false);
    }
  }

  if (!view || !form) return null;
  const decision = view.latest?.decision ?? null;
  const num = (key: keyof ScalingPolicy) => ({
    type: "number" as const,
    value: String(form[key] ?? 0),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: Number(e.target.value) }),
  });

  return (
    <>
      <BusinessNumbersPanel numbers={view.business ?? null} />
      <div className="table-wrapper" style={{ marginBottom: "1.5rem", padding: "1rem" }}>
        <h2 style={{ marginTop: 0 }}>収益連動スケーリング</h2>
        {!decision ? (
          <p className="page-lead">まだ判定がありません(1日1回 /api/cron/capacity-governor で記録されます)。</p>
        ) : (
          <>
            <p>
              <span className={view.serviceState.serviceMode === "protect" ? "badge error" : "badge ok"}>
                {view.serviceState.serviceMode === "protect" ? "保護モード(AI停止・同期は継続)" : "通常運転"}
              </span>{" "}
              <span className={view.serviceState.signupsOpen ? "badge ok" : "badge warn"}>
                {view.serviceState.signupsOpen ? "新規登録受付中" : "新規登録停止中"}
              </span>{" "}
              <span className="badge">{ACTION_LABEL[decision.action.kind] ?? decision.action.kind}</span>{" "}
              <span className="page-lead">{view.latest!.takenOn} 判定</span>
            </p>
            {"detail" in decision.action && <p>{decision.action.detail}</p>}
            {(decision.action.kind === "request_approval" || decision.action.kind === "auto_upgrade") && (
              <p className="page-lead">{decision.action.option.instructions}</p>
            )}
            <table>
              <thead>
                <tr>
                  <th>項目</th>
                  <th>使用率</th>
                  <th>70%到達</th>
                  <th>上限到達</th>
                </tr>
              </thead>
              <tbody>
                {decision.resources.map((r) => (
                  <tr key={r.resource}>
                    <td>{RESOURCE_LABEL[r.resource] ?? r.resource}</td>
                    <td>
                      <span className={r.status === "ok" ? "badge ok" : r.status === "watch" ? "badge warn" : "badge error"}>{Math.round(r.fraction * 100)}%</span>
                    </td>
                    <td>{r.daysToWatch === null ? "—" : `約${Math.round(r.daysToWatch)}日`}</td>
                    <td>{r.daysToLimit === null ? "—" : `約${Math.round(r.daysToLimit)}日`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="page-lead">
              月額インフラ費 {yen(decision.monthlyInfraCostJpy)} / 月間粗利見込み {yen(decision.monthlyMarginJpy)}
            </p>
            {decision.treasury && (
              <p>
                使ってよいお金 <strong>{yen(decision.treasury.availableFundsJpy)}</strong>
                {decision.treasury.stale && <span className="badge warn">残高の確認が古い</span>}
                <br />
                <span className="page-lead">
                  銀行に届いたお金から、消費税 {yen(decision.treasury.consumptionTaxReserveJpy)}・返金と異議申し立ての備え{" "}
                  {yen(decision.treasury.refundReserveJpy + decision.treasury.chargebackReserveJpy)}・これからの支払い{" "}
                  {yen(decision.treasury.fixedCostReserveJpy + decision.treasury.unpaidBillsJpy)}を引いた額です。Stripe にあってまだ銀行に届いていない{" "}
                  {yen(decision.treasury.inTransitJpy)}は入れていません。
                </span>
              </p>
            )}
            {decision.alerts.length > 0 && (
              <ul>
                {decision.alerts.map((a, i) => (
                  <li key={i}>
                    <span className="badge warn">{a.kind}</span> {a.detail}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        <h3>方針(運営者が入力)</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "0.75rem" }}>
          <label>
            承認済み月額予算(円)
            <input min={0} {...num("approvedMonthlyBudgetJpy")} />
          </label>
          <label>
            銀行残高(円)
            <input {...num("bankBalanceJpy")} />
          </label>
          <label>
            残高確認日
            <input
              type="date"
              value={form.bankBalanceConfirmedOn ?? ""}
              onChange={(e) => setForm({ ...form, bankBalanceConfirmedOn: e.target.value || null })}
            />
          </label>
          <label>
            未払いの請求(円)
            <input min={0} {...num("unpaidBillsJpy")} />
          </label>
          <label>
            予定している固定費(円)
            <input min={0} {...num("upcomingFixedCostsJpy")} />
          </label>
          <label>
            必要な資金の月数
            <input min={1} max={24} {...num("requiredRunwayMonths")} />
          </label>
        </div>
        <p style={{ marginBottom: "0.25rem" }}>利用中の有料プラン(契約後にチェック)</p>
        {view.upgradeOptions.map((o) => (
          <label key={o.id} style={{ display: "block" }}>
            <input
              type="checkbox"
              checked={form.activeUpgrades.includes(o.id)}
              onChange={(e) =>
                setForm({
                  ...form,
                  activeUpgrades: e.target.checked ? [...form.activeUpgrades, o.id] : form.activeUpgrades.filter((id) => id !== o.id),
                })
              }
            />{" "}
            {o.id}({yen(o.monthlyCostJpy)}/月)
          </label>
        ))}
        <p className="page-lead">保存しても契約・課金は一切行われません。有料化は各サービスの管理画面で行い、ここに記録してください。</p>
        <button type="button" onClick={save} disabled={saving}>
          {saving ? "保存中..." : "方針を保存"}
        </button>
      </div>
    </>
  );
}
