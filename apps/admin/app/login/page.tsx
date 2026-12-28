"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { returnTo } from "@/lib/return-to";
import QRCode from "qrcode";
import { type FormEvent, useEffect, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase-client";
import { supabaseErrorMessage } from "@/lib/supabase-error-copy";
import { OtpInput } from "@/components/OtpInput";
import { EyeIcon, EyeOffIcon, ShieldIcon } from "@/components/icons";
import { BrandMark } from "@/components/BrandMark";

type Stage =
  | { step: "credentials" }
  | { step: "totp-setup"; factorId: string; sharedSecret: string; setupUri: string }
  | { step: "totp-code"; factorId: string };

function Brand() {
  return (
    <div className="auth-brand">
      <BrandMark />
      <strong>
        BASE <span className="app-brand-ebay">eBay</span> Sync
      </strong>
    </div>
  );
}

function PasswordField({
  label,
  value,
  onChange,
  autoFocus,
  minLength,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  minLength?: number;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="auth-field">
      <label>
        {label}
        <div className="auth-password-field">
          <input
            type={visible ? "text" : "password"}
            required
            minLength={minLength}
            autoFocus={autoFocus}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          <button
            type="button"
            className="auth-password-toggle"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? "パスワードを隠す" : "パスワードを表示"}
          >
            {visible ? <EyeOffIcon /> : <EyeIcon />}
          </button>
        </div>
      </label>
    </div>
  );
}

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [stage, setStage] = useState<Stage>({ step: "credentials" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [showMfaHelp, setShowMfaHelp] = useState(false);

  // Signed in already, code and all (a bookmark of this page, or signed in on another tab).
  useEffect(() => {
    // Just signed up: the account to sign in to is the new one.
    if (new URLSearchParams(window.location.search).has("signup")) return;
    void (async () => {
      const { data } = await getSupabaseClient().auth.mfa.getAuthenticatorAssuranceLevel();
      if (data?.currentLevel === "aal2") router.replace(returnTo(window.location.search));
    })().catch(() => undefined);
  }, [router]);

  useEffect(() => {
    if (stage.step !== "totp-setup") {
      setQrDataUrl(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(stage.setupUri, { width: 200, margin: 1 })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [stage]);

  async function onSubmitCredentials(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const supabase = getSupabaseClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
      if (signInError) throw signInError;

      // Every admin account is provisioned via Supabase's admin createUser API (self-signup
      // is disabled) with MFA required -- so exactly one of these two branches always fires
      // on a fresh password sign-in: no factor enrolled yet (first-ever login), or an
      // existing factor whose challenge this session hasn't completed yet.
      const { data: factorsData, error: factorsError } = await supabase.auth.mfa.listFactors();
      if (factorsError) throw factorsError;
      const existingFactor = factorsData.totp[0];

      if (!existingFactor) {
        const { data: enrollData, error: enrollError } = await supabase.auth.mfa.enroll({ factorType: "totp" });
        if (enrollError) throw enrollError;
        setCode("");
        setStage({
          step: "totp-setup",
          factorId: enrollData.id,
          sharedSecret: enrollData.totp.secret,
          setupUri: enrollData.totp.uri,
        });
        return;
      }

      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.currentLevel === "aal2") {
        router.replace(returnTo(window.location.search));
        return;
      }
      setCode("");
      setStage({ step: "totp-code", factorId: existingFactor.id });
    } catch (err) {
      setError(supabaseErrorMessage(err, "ログインできませんでした。しばらくしてからもう一度お試しください。"));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitCode(value: string) {
    if (submitting || stage.step === "credentials") return;
    setSubmitting(true);
    setError(null);
    try {
      const { error: verifyError } = await getSupabaseClient().auth.mfa.challengeAndVerify({
        factorId: stage.factorId,
        code: value,
      });
      if (verifyError) throw verifyError;
      router.replace(returnTo(window.location.search));
    } catch (err) {
      setError(supabaseErrorMessage(err, "確認コードを確認できませんでした。もう一度お試しください。"));
      setCode("");
    } finally {
      setSubmitting(false);
    }
  }

  if (stage.step === "totp-setup" || stage.step === "totp-code") {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <Brand />
          <h1>2段階認証</h1>
          {stage.step === "totp-setup" ? (
            <div style={{ marginTop: "1rem", fontSize: "0.85rem", color: "var(--fg-muted)" }}>
              <p style={{ margin: 0 }}>
                初回ログインです。認証アプリ(Google Authenticator、1Password等)でQRコードを読み取るか、下のキーを手動で登録してください。
              </p>
              {qrDataUrl && (
                <div className="qr-wrap">
                  <img src={qrDataUrl} alt="TOTP設定用QRコード" width={200} height={200} />
                </div>
              )}
              <code style={{ display: "block", padding: "0.5rem", background: "var(--neutral-soft)", borderRadius: 6, wordBreak: "break-all" }}>
                {stage.sharedSecret}
              </code>
            </div>
          ) : (
            <p style={{ marginTop: "0.75rem", fontSize: "0.85rem", color: "var(--fg-muted)" }}>認証アプリの6桁のコードを入力してください。</p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitCode(code);
            }}
            style={{ marginTop: "1.25rem" }}
          >
            <OtpInput value={code} onChange={setCode} onComplete={submitCode} disabled={submitting} />
            {error && (
              <p className="auth-error" style={{ marginTop: "1rem" }}>
                {error}
              </p>
            )}
            <button type="submit" disabled={submitting || code.length !== 6} style={{ width: "100%", marginTop: "1.1rem" }}>
              {submitting ? "確認中..." : "確認してログイン"}
            </button>
          </form>

          {stage.step === "totp-code" && (
            <p style={{ marginTop: "0.7rem", fontSize: "0.78rem", color: "var(--fg-subtle)", textAlign: "center" }}>
              コードは一定時間で更新されます。
            </p>
          )}

          <div style={{ marginTop: "1rem", textAlign: "center" }}>
            <button
              type="button"
              onClick={() => setShowMfaHelp((v) => !v)}
              style={{ background: "none", border: "none", color: "var(--accent)", fontSize: "0.8rem", cursor: "pointer", padding: 0 }}
            >
              認証アプリを使えない場合
            </button>
            {showMfaHelp && (
              <p style={{ marginTop: "0.6rem", fontSize: "0.78rem", color: "var(--fg-subtle)", lineHeight: 1.6, textAlign: "left" }}>
                認証アプリ・デバイスを紛失した場合、ご自身での再設定はできません。ご本人と確かめてから、こちらでつなぎ直します。<Link href="/support">サポート</Link>の連絡先に、登録したメールアドレスからご連絡ください。
              </p>
            )}
          </div>

          <div className="auth-callout warn" style={{ marginTop: "1.25rem" }}>
            <ShieldIcon />
            <span>コードを他人に共有しないでください。第三者に教えると、アカウントが不正に利用されるおそれがあります。</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <Brand />
        <p className="auth-tagline">国内と海外の販売を、ひとつに。</p>
        <h1>ログイン</h1>
        <form onSubmit={onSubmitCredentials} style={{ marginTop: "1.25rem" }}>
          <div className="auth-field">
            <label>
              メールアドレス
              <input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
          </div>
          <PasswordField label="パスワード" value={password} onChange={setPassword} />
          <div className="auth-links-row">
            <Link href="/forgot-password">パスワードを忘れた方</Link>
          </div>
          {error && <p className="auth-error">{error}</p>}
          <button type="submit" disabled={submitting} style={{ width: "100%" }}>
            {submitting ? "サインイン中..." : "ログイン"}
          </button>
        </form>

        <div className="auth-divider">または</div>
        <Link href="/signup" className="auth-secondary-action">
          招待コードをお持ちの方 新規登録
        </Link>

        <div className="auth-callout">
          <ShieldIcon />
          <span>ログイン後に2段階認証を行います。大切なアカウントを守るため、セキュリティを強化しています。</span>
        </div>
      </div>
    </div>
  );
}
