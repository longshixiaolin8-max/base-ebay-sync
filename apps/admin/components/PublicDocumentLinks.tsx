"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getCurrentSession } from "@/lib/supabase-client";

function useSignedIn(): boolean {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    getCurrentSession()
      .then((session) => setSignedIn(session !== null))
      .catch(() => {});
  }, []);
  return signedIn;
}

/** These pages have no menu, so a signed-in shop needs its way back instead of 「新規登録」. */
export function PublicDocumentLinks() {
  if (useSignedIn()) return <Link href="/dashboard" className="landing-login-link">ホームに戻る</Link>;
  return (
    <>
      <Link href="/signup" className="landing-login-link">新規登録</Link>
      <Link href="/login" className="landing-login-link">ログイン</Link>
    </>
  );
}

/** The way back at the end of the page: the only one on a phone, where the top links are hidden. */
export function PublicDocumentBack() {
  return useSignedIn() ? <Link href="/dashboard">← ホームに戻る</Link> : <Link href="/">← トップに戻る</Link>;
}
