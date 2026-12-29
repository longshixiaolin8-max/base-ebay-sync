"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { ApiError, publicApiPost } from "@/lib/api-client";
import { codeWaitText } from "@/lib/api-error-text";
import { OtpInput } from "@/components/OtpInput";
import { BrandMark } from "@/components/BrandMark";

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

type Stage = { step: "request" } | { step: "confirm" };

/**
 * Self-service password reset. The 6-digit code is issued and checked by this app's own
 * /api/signup endpoint (actions reset_start / reset_confirm) and sent through the same
 * email provider as the signup code -- not by Supabase's recovery email, whose template
 * can't be edited without custom SMTP (it sends a link, not a code) and whose built-in
 * sender only reaches the project's team members. This is separate from the
 * MFA-device-loss recovery flow (still admin-assisted only, see login page and the README
 * runbook): losing a password is self-serviceable, losing the authenticator app is not,
 * since that would let anyone who resets a password also bypass MFA.
 */
export default function ForgotPasswordPage() {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>({ step: "request" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onRequestCode(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await publicApiPost("/api/signup", { action: "reset_start", email });
      setStage({ step: "confirm" });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(codeWaitText(err.message));
      } else {
        setError("確認コードを送信できませんでした。しばらくしてからもう一度お試しください。");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmWithCode(value: string) {
    if (submitting || newPassword.length < 12) return;
    setSubmitting(true);
    setError(null);
    try {
      await publicApiPost("/api/signup", {
        action: "reset_confirm",
        email,
        confirmationCode: value,
        password: newPassword,
      });
      setNotice("パスワードを更新しました。新しいパスワードでログインしてください。");
      setTimeout(() => router.replace("/login"), 1500);
    } catch (err) {
      if (err instanceof ApiError && err.message.includes("weak_password")) {
        setError("パスワードは12文字以上で、大文字・小文字・数字・記号をすべて含めてください。");
      } else if (err instanceof ApiError && err.status === 429) {
        setError("確認回数の上限に達しました。最初からやり直して、新しいコードを受け取ってください。");
      } else {
        setError("確認コードが正しくないか、有効期限(10分)が切れています。最新のコードを入力してください。");
        setCode("");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (stage.step === "confirm") {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <Brand />
          <h1>確認コードの入力</h1>
          <p style={{ marginTop: "0.5rem", fontSize: "0.85rem", color: "var(--fg-muted)" }}>
            {email} が登録済みであれば、確認コードを送信しました(10分間有効)。コードと新しいパスワードを入力してください。
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void confirmWithCode(code);
            }}
            style={{ marginTop: "1.25rem" }}
          >
            <div style={{ marginBottom: "1rem" }}>
              <OtpInput value={code} onChange={setCode} disabled={submitting} />
            </div>
            <div className="auth-field">
              <label>
                新しいパスワード
                <input
                  type="password"
                  required
                  minLength={12}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </label>
              <p style={{ fontSize: "0.75rem", color: "var(--fg-subtle)", marginTop: "0.3rem" }}>
                12文字以上で、大文字・小文字・数字・記号を組み合わせてください。
              </p>
            </div>
            {error && <p className="auth-error">{error}</p>}
            {notice && (
              <p className="auth-error" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
                {notice}
              </p>
            )}
            <button type="submit" disabled={submitting || code.length !== 6 || newPassword.length < 12} style={{ width: "100%" }}>
              {submitting ? "更新中..." : "パスワードを更新"}
            </button>
          </form>
          <p className="auth-footnote">
            <Link href="/login">ログインに戻る</Link>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <Brand />
        <h1>パスワードの再設定</h1>
        <p style={{ marginTop: "0.5rem", fontSize: "0.85rem", color: "var(--fg-muted)" }}>
          登録済みのメールアドレスに確認コードを送信します。
        </p>
        <form onSubmit={onRequestCode} style={{ marginTop: "1.25rem" }}>
          <div className="auth-field">
            <label>
              メールアドレス
              <input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
          </div>
          {error && <p className="auth-error">{error}</p>}
          <button type="submit" disabled={submitting} style={{ width: "100%" }}>
            {submitting ? "送信中..." : "確認コードを送信"}
          </button>
        </form>
        <p className="auth-footnote">
          <Link href="/login">ログインに戻る</Link>
        </p>
      </div>
    </div>
  );
}
