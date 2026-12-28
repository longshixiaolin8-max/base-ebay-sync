"use client";

import { useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPatch } from "@/lib/api-client";
import { LoadFailed } from "@/components/Skeleton";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import type { NotificationPreferences } from "./types";

/** Only what is really sent: billingNotice by stripe-webhook, inventoryDiffAlert by lambda-shared's
 *  alertDoubleSale. The other saved keys (aiDraftCompleted, oauthExpiryNotice, importantNotice)
 *  send nothing yet, so a switch for them would promise what does not happen. */
const NOTICES: { key: keyof NotificationPreferences; label: string; description: string }[] = [
  { key: "inventoryDiffAlert", label: "売り越しのお知らせ", description: "同じ商品が BASE と eBay の両方で売れて、在庫が足りないとき" },
  { key: "billingNotice", label: "支払いのお知らせ", description: "支払いができなかったときや、契約が終わるとき" },
];

/** Whether mail can go out, and where to. */
interface MailState {
  emailReady?: boolean;
  emailTo?: string | null;
}

/** Said before the switches: a switch that is on does not help if no mail can be sent. */
function mailNote({ emailReady, emailTo }: MailState): string {
  if (emailReady === false) return "いまはメールを送る準備ができていないため、オンにしても届きません。同じお知らせは「ホーム」と「同期エラー」で見られます。";
  if (!emailTo) return "連絡先メールアドレスがまだ入っていないため、届きません。となりの「プラン」で入れてください。";
  return `${emailTo} にメールで送ります。`;
}

export default function NotificationsTab() {
  const { notify } = useToast();
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [mail, setMail] = useState<MailState>({});
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    apiGet<NotificationPreferences & MailState>("/admin/tenant/notification-preferences")
      .then((res) => {
        setPrefs(res);
        setMail(res);
      })
      .catch((err) => notify(`通知設定を読み込めませんでした: ${apiErrorText(err)}`))
      .finally(() => setLoading(false));
  }, [notify, attempt]);

  async function toggle(key: keyof NotificationPreferences, next: boolean) {
    if (!prefs) return;
    const prev = prefs;
    setPrefs({ ...prefs, [key]: next });
    setSavingKey(key);
    try {
      const updated = await apiPatch<NotificationPreferences>("/admin/tenant/notification-preferences", { [key]: next });
      setPrefs(updated);
    } catch (err) {
      setPrefs(prev);
      notify(`通知設定の更新に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setSavingKey(null);
    }
  }

  if (loading) return <div className="card card-pad">読み込み中...</div>;
  if (!prefs)
    return (
      <div className="card card-pad">
        <LoadFailed what="通知の設定を" onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    );

  return (
    <Card style={{ maxWidth: 640 }}>
      <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.5rem" }}>メールのお知らせ</h2>
      <p className="settings-disabled-note">{mailNote(mail)}</p>
      <div style={{ marginTop: "0.5rem" }}>
        {NOTICES.map(({ key, label, description }) => (
          <div key={key} className="settings-row">
            <div className="settings-row-text">
              <strong>{label}</strong>
              <span>{description}</span>
            </div>
            <Switch checked={prefs[key]} onChange={(next) => toggle(key, next)} label={label} disabled={savingKey === key} />
          </div>
        ))}
      </div>
    </Card>
  );
}
