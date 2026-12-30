"use client";

import { useState } from "react";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { putAwayQuestion } from "@/lib/gone-from-base";

/** Said at the top of a product BASE no longer has: what that means, and the one press that puts it away. */
export function GoneFromBase({ productId, title, onEbay, onDone }: { productId: string; title: string; onEbay: boolean; onDone: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function putAway() {
    if (!window.confirm(putAwayQuestion([title]))) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/admin/products/${productId}/put-away`, {});
      onDone("片づけました。プランで扱える商品の数に、1件分の空きができました。");
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card card-pad">
      <h2 className="section-eyebrow" style={{ textTransform: "none" }}>この商品は、BASE に見つかりません</h2>
      <p className="inventory-detail-hint">BASE で削除したか、BASE の別のお店につなぎ替えた商品です。</p>
      {onEbay ? (
        <p className="inventory-detail-hint">
          eBay では、まだ売られています。もう売らないときは、先に eBay のセラーハブで出品を終了してください。そのあと、ここで片づけられます。
        </p>
      ) : (
        <>
          <p className="inventory-detail-hint">もう扱わないときは、片づけると、プランで扱える商品の数に空きができます。記録は残り、あとで元に戻せます。</p>
          <button type="button" className="secondary" disabled={busy} onClick={() => void putAway()} style={{ marginTop: "0.5rem" }}>
            {busy ? "片づけています..." : "この商品を片づける"}
          </button>
        </>
      )}
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
