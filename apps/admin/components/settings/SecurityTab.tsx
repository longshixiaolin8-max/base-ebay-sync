"use client";

import { apiErrorText } from "@/lib/api-client";
import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { ShieldIcon } from "@/components/icons";
import { changePassword } from "@/lib/change-password";
import { isStrongPassword, PASSWORD_RULE } from "@/lib/password-rule";
import { getSupabaseClient } from "@/lib/supabase-client";

export default function SecurityTab() {
  const { notify } = useToast();
  const [mfaEnabled, setMfaEnabled] = useState<boolean | null>(null);
  const [mfaError, setMfaError] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);

  function loadMfaPreference() {
    setMfaError(false);
    getSupabaseClient()
      .auth.mfa.listFactors()
      .then(({ data, error: listError }) => {
        if (listError) throw listError;
        setMfaEnabled(data.totp.some((f) => f.status === "verified"));
      })
      .catch(() => {
        setMfaEnabled(null);
        setMfaError(true);
      });
  }

  useEffect(() => {
    loadMfaPreference();
  }, []);

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError("新しいパスワードが一致しません。");
      return;
    }
    if (!isStrongPassword(newPassword)) {
      setError(`新しいパスワードは${PASSWORD_RULE}`);
      return;
    }
    setChanging(true);
    try {
      await changePassword(getSupabaseClient(), oldPassword, newPassword);
      notify("パスワードを変更しました。", "success");
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setChanging(false);
    }
  }

  return (
    <div className="settings-grid">
      <Card>
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.75rem" }}>パスワード変更</h2>
        <form onSubmit={handleChangePassword}>
          {error && <div className="auth-error">{error}</div>}
          <label className="settings-field">
            現在のパスワード
            <input type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} required autoComplete="current-password" />
          </label>
          <label className="settings-field">
            新しいパスワード
            <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required autoComplete="new-password" minLength={12} />
            <span style={{ fontSize: "0.75rem", color: "var(--fg-subtle)", fontWeight: 400 }}>{PASSWORD_RULE}</span>
          </label>
          <label className="settings-field">
            新しいパスワード(確認)
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              autoComplete="new-password"
              minLength={12}
            />
          </label>
          <div className="settings-form-actions">
            <button type="submit" disabled={changing}>
              {changing ? "変更中..." : "パスワードを変更"}
            </button>
          </div>
        </form>
      </Card>

      <Card>
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
          <ShieldIcon width={18} height={18} />
          <h2 style={{ fontSize: "0.95rem", margin: 0 }}>2段階認証</h2>
        </div>
        <div className="settings-row" style={{ marginTop: "0.5rem" }}>
          <div className="settings-row-text">
            <strong>認証アプリの6桁のコード</strong>
            <span>はじめてのログインで、必ず設定します。</span>
          </div>
          <Badge tone={mfaError ? "error" : mfaEnabled === null ? "neutral" : mfaEnabled ? "ok" : "error"}>
            {mfaError ? "取得失敗" : mfaEnabled === null ? "確認中..." : mfaEnabled ? "有効" : "未設定"}
          </Badge>
        </div>
        {mfaError && (
          <p className="settings-disabled-note">
            設定状況を読み込めませんでした。
            <button type="button" className="secondary" onClick={loadMfaPreference} style={{ marginLeft: "0.5rem" }}>
              再読み込み
            </button>
          </p>
        )}
        <p className="settings-disabled-note">
          <span>認証アプリの入れ直しや取り消しは、この画面ではできません。スマホをなくしたときや機種変更でコードが出なくなったときは、<Link href="/support">サポート</Link>にご連絡ください。ご本人と確かめてから、つなぎ直します。</span>
        </p>
      </Card>

      <Card>
        <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.5rem" }}>操作の記録</h2>
        <p style={{ fontSize: "0.85rem", margin: "0 0 0.75rem" }}>接続・価格・自動出品などの設定の変更は、「操作の記録」に残ります。パスワードと、お知らせメールの設定の変更は残りません。</p>
        <Link href="/audit-log" className="secondary" style={{ display: "inline-block", padding: "0.5rem 1rem", borderRadius: "var(--radius-sm)" }}>
          操作の記録を見る
        </Link>
      </Card>
    </div>
  );
}
