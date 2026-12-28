"use client";

import { useCallback, useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPatch } from "@/lib/api-client";
import {
  buyerShippingNote,
  sentFromUsNote,
  initialChoice,
  missingKinds,
  paymentLine,
  returnLine,
  shippingLines,
  type SellerPolicies,
} from "@/lib/ebay-policy-copy";

/** Where a seller makes and edits these settings (eBay help, "Business policies"). */
const EBAY_POLICIES = "https://www.ebay.com/bp/manage";

/**
 * 送料・支払い・返品の設定を、お店が eBay ですでに作ってあるものから選ぶ (decision 98).
 * Reads them from eBay (GET /admin/ebay/policies, read only) and saves only the choice here
 * (PATCH): nothing is created or changed on eBay.
 */
export function EbayPolicyPicker({ onSaved }: { onSaved: () => void }) {
  const [data, setData] = useState<SellerPolicies | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [choice, setChoice] = useState({ fulfillment: "", payment: "", return: "" });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<SellerPolicies>("/admin/ebay/policies");
      setData(res);
      setChoice({
        fulfillment: initialChoice(res.fulfillment, res.selected.fulfillmentPolicyId),
        payment: initialChoice(res.payment, res.selected.paymentPolicyId),
        return: initialChoice(res.return, res.selected.returnPolicyId),
      });
      setSaved(
        Boolean(res.selected.fulfillmentPolicyId) &&
          res.fulfillment.some((x) => x.id === res.selected.fulfillmentPolicyId) &&
          res.payment.some((x) => x.id === res.selected.paymentPolicyId) &&
          res.return.some((x) => x.id === res.selected.returnPolicyId),
      );
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await apiPatch("/admin/ebay/policies", {
        fulfillmentPolicyId: choice.fulfillment,
        paymentPolicyId: choice.payment,
        returnPolicyId: choice.return,
      });
      setSaved(true);
      onSaved();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setSaving(false);
    }
  }

  if (!data) {
    return (
      <div className="ebay-policy-picker">
        {error ? (
          <>
            <p className="ebay-policy-note error">eBay から設定を読めませんでした。eBay の接続を確かめて、もう一度読み込んでください。({error})</p>
            <button type="button" className="secondary" onClick={() => void load()} disabled={loading}>
              {loading ? "読み込み中..." : "もう一度読み込む"}
            </button>
          </>
        ) : (
          <p className="ebay-policy-note">eBay から設定を読み込んでいます...</p>
        )}
      </div>
    );
  }

  const missing = missingKinds(data);
  if (missing.length > 0) {
    return (
      <div className="ebay-policy-picker">
        <p className="ebay-policy-note">
          eBay に、まだ {missing.join("・")} の設定がありません。<a href={EBAY_POLICIES} target="_blank" rel="noreferrer">eBay の設定の画面</a>で作ってから、「もう一度読み込む」を押してください。
          日本から送る場合は、海外向けの送り方と送料を入れておくと安心です。
        </p>
        <button type="button" className="secondary" onClick={() => void load()} disabled={loading}>
          {loading ? "読み込み中..." : "もう一度読み込む"}
        </button>
      </div>
    );
  }

  const ready = Boolean(choice.fulfillment && choice.payment && choice.return);
  const set = (kind: keyof typeof choice) => (e: React.ChangeEvent<HTMLSelectElement>) => {
    setChoice((c) => ({ ...c, [kind]: e.target.value }));
    setSaved(false);
  };
  const ship = data.fulfillment.find((x) => x.id === choice.fulfillment);
  const shipNote = ship && buyerShippingNote(ship);
  const fromUs = ship && sentFromUsNote(ship);
  const pay = data.payment.find((x) => x.id === choice.payment);
  const ret = data.return.find((x) => x.id === choice.return);

  return (
    <div className="ebay-policy-picker">
      <div className="ebay-policy-row">
        <label className="ebay-policy-label" htmlFor="ebay-policy-fulfillment">
          送料(配送)
        </label>
        <select id="ebay-policy-fulfillment" value={choice.fulfillment} onChange={set("fulfillment")}>
          <option value="">選んでください</option>
          {data.fulfillment.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {ship && (
          <ul className="ebay-policy-detail">
            {shippingLines(ship).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {fromUs && <p className="ebay-policy-note error" role="status">{fromUs}</p>}
        {shipNote && <p className={`ebay-policy-note${shipNote.ok ? "" : " error"}`} role="status">{shipNote.text}</p>}
      </div>
      <div className="ebay-policy-row">
        <label className="ebay-policy-label" htmlFor="ebay-policy-payment">
          支払い
        </label>
        <select id="ebay-policy-payment" value={choice.payment} onChange={set("payment")}>
          <option value="">選んでください</option>
          {data.payment.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {pay && <p className="ebay-policy-detail">{paymentLine(pay)}</p>}
      </div>
      <div className="ebay-policy-row">
        <label className="ebay-policy-label" htmlFor="ebay-policy-return">
          返品
        </label>
        <select id="ebay-policy-return" value={choice.return} onChange={set("return")}>
          <option value="">選んでください</option>
          {data.return.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {ret && <p className="ebay-policy-detail">{returnLine(ret)}</p>}
      </div>
      {error && <p className="ebay-policy-note error">保存できませんでした: {error}</p>}
      <div className="ebay-policy-actions">
        {saved ? (
          <span className="badge ok">この設定で出品します</span>
        ) : (
          <button type="button" onClick={() => void save()} disabled={!ready || saving}>
            {saving ? "保存中..." : "この設定を使う"}
          </button>
        )}
        <button type="button" className="secondary" onClick={() => void load()} disabled={loading}>
          {loading ? "読み込み中..." : "eBay から読み直す"}
        </button>
      </div>
      <p className="ebay-policy-note">中身を変えたいときは、<a href={EBAY_POLICIES} target="_blank" rel="noreferrer">eBay の設定の画面</a>で直してから読み直してください。このサービスは eBay の設定を書き換えません。</p>
    </div>
  );
}
