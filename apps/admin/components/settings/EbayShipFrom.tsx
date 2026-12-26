"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/Toast";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { jpPostcode, placeText, type ShipFromAddress, type ShipFromState } from "./ship-from";

const FIELDS = [
  { key: "postalCode", label: "郵便番号", placeholder: "100-0001" },
  { key: "stateOrProvince", label: "都道府県", placeholder: "東京都" },
  { key: "city", label: "市区町村", placeholder: "千代田区" },
  { key: "addressLine1", label: "番地・建物名", placeholder: "千代田1-1" },
] as const;

/** Where the shop ships from: eBay's own registered places first, an address only without one. */
export function EbayShipFrom({ onDone }: { onDone: () => void }) {
  const { notify } = useToast();
  const [state, setState] = useState<ShipFromState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [form, setForm] = useState({ postalCode: "", stateOrProvince: "", city: "", addressLine1: "" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      setState(await apiGet<ShipFromState>("/admin/ebay/location"));
    } catch (err) {
      setFailed(apiErrorText(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function save(body: { merchantLocationKey: string; address?: ShipFromAddress }) {
    setBusy(true);
    try {
      const { merchantLocationKey: current, reused } = await apiPost<{ merchantLocationKey: string; reused: boolean }>("/admin/ebay/location", body);
      notify("発送元の住所を決めました。", "success");
      onDone();
      // A place just registered is shown from what was typed: eBay's list may not have it yet.
      if (reused || !body.address) await load();
      else setState((s) => ({ current, locations: [...(s?.locations ?? []), { merchantLocationKey: current, usable: true, location: { address: body.address } }] }));
    } catch (err) {
      notify(`発送元の住所を決められませんでした: ${apiErrorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  function register() {
    const postalCode = jpPostcode(form.postalCode);
    if (!postalCode) return notify("郵便番号は7けたの数字で入れてください。");
    if (!form.stateOrProvince.trim() || !form.city.trim() || !form.addressLine1.trim()) return notify("都道府県・市区町村・番地を入れてください。");
    void save({
      merchantLocationKey: "warehouse-1",
      address: { postalCode, stateOrProvince: form.stateOrProvince.trim(), city: form.city.trim(), addressLine1: form.addressLine1.trim(), country: "JP" },
    });
  }

  if (failed) {
    return (
      <div className="auth-error" role="alert">
        eBay に登録されている発送元を確かめられませんでした: {failed}
        <button type="button" className="secondary" style={{ marginTop: "0.6rem" }} onClick={() => void load()}>
          もう一度確かめる
        </button>
      </div>
    );
  }
  if (!state) return <p className="inventory-detail-hint">eBay に登録されている発送元を確かめています...</p>;

  const usable = state.locations.filter((l) => l.usable);
  const current = usable.find((l) => l.merchantLocationKey === state.current);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
      {state.current && !current && (
        <div className="auth-error" role="alert">
          決めてある発送元は、eBay で止められているか、国や郵便番号がありません。このままでは出品できないので、選び直してください。
        </div>
      )}
      {usable.map((l) => (
        <div key={l.merchantLocationKey} className="card card-pad" style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
          <span style={{ flex: 1, fontSize: "0.9rem" }}>{placeText(l)}</span>
          {l === current ? (
            <span className="badge ok">使っています</span>
          ) : (
            <button type="button" onClick={() => void save({ merchantLocationKey: l.merchantLocationKey })} disabled={busy}>
              {busy ? "処理中..." : "ここから送る"}
            </button>
          )}
        </div>
      ))}
      {usable.length > 1 && <p className="inventory-detail-hint">変えると、これから出す商品に使います。もう出ている商品はそのままです。</p>}
      {usable.length === 0 && (
        <>
          <p style={{ fontSize: "0.85rem", color: "var(--fg-muted)", margin: 0 }}>商品を送る場所の住所を入れてください（日本の住所）。</p>
          {FIELDS.map((f) => (
            <label key={f.key} style={{ fontSize: "0.8rem", display: "flex", flexDirection: "column", gap: "0.3rem" }}>
              {f.label}
              <input
                type="text"
                inputMode={f.key === "postalCode" ? "numeric" : undefined}
                value={form[f.key]}
                placeholder={f.placeholder}
                onChange={(e) => setForm((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </label>
          ))}
          <button type="button" onClick={register} disabled={busy}>
            {busy ? "処理中..." : "この住所に決める"}
          </button>
        </>
      )}
    </div>
  );
}
