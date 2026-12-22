"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";

export const EBAY_SANDBOX_NOTICE =
  "eBay はテスト用の環境(Sandbox)につながっています。ここで出品しても実際の eBay には出ず、売れることもありません。本物の eBay に切り替えるには、運営者が eBay の本番用の鍵を設定する必要があります。";

/**
 * Says so plainly when this service talks to eBay's Sandbox (the operator's eBay keys are the
 * test ones): listings made there never reach real buyers. Shows nothing otherwise.
 */
export function EbaySandboxNotice({ sandbox }: { sandbox?: boolean }) {
  const [fetched, setFetched] = useState<boolean | null>(null);
  useEffect(() => {
    if (sandbox !== undefined) return;
    apiGet<{ ebaySandbox?: boolean }>("/admin/oauth/status")
      .then((s) => setFetched(Boolean(s.ebaySandbox)))
      .catch(() => setFetched(false));
  }, [sandbox]);
  const on = sandbox ?? fetched;
  if (!on) return null;
  return (
    <p className="ebay-sandbox-notice" role="status">
      <strong>テスト環境</strong> {EBAY_SANDBOX_NOTICE}
    </p>
  );
}
