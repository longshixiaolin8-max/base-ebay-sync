"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { buyerShippingNote, type SellerPolicies } from "@/lib/ebay-policy-copy";

/** What the eBay shipping setting in use charges the buyer. Nothing while it is not chosen or cannot be read. */
export function BuyerShippingNote() {
  const [note, setNote] = useState<ReturnType<typeof buyerShippingNote>>(null);
  useEffect(() => {
    apiGet<SellerPolicies>("/admin/ebay/policies")
      .then((res) => {
        const used = res.fulfillment.find((x) => x.id === res.selected.fulfillmentPolicyId);
        setNote(used ? buyerShippingNote(used) : null);
      })
      .catch(() => setNote(null)); // not connected yet: the connection page says so
  }, []);
  if (!note) return null;
  return note.ok ? (
    <p className="inventory-detail-hint">{note.text}</p>
  ) : (
    <p className="auth-error" role="status">
      {note.text} <Link href="/onboarding/?step=shipping">eBay の配送の設定を見る</Link>
    </p>
  );
}
