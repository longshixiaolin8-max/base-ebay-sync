"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { describeConnectError, describeConnectionsLoadError, fetchConnectUrl, oauthResultMessage } from "@/lib/channel-connect";
import { relativeTime } from "@/lib/format";
import { CHANNEL_META, DISPLAYED_CHANNELS, type DisplayedChannel } from "@/lib/channel-meta";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import { StatusBadge, Badge } from "@/components/ui/Badge";
import { PlugIcon } from "@/components/icons";
import type { ConnectionDetailLite, ConnectionsResponseLite } from "./types";

function expiresAtLabel(expiresAt: string | null): string {
  if (!expiresAt) return "未接続";
  const days = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
  const absolute = new Date(expiresAt).toLocaleString("ja-JP");
  if (days < 0) return `期限切れ(${absolute})`;
  return `${absolute}(あと${days}日)`;
}

function ConnectionRow({
  channel,
  detail,
  loading,
  loadError,
  onCheck,
  onConnect,
  onDisconnect,
  checking,
  disconnecting,
  redirecting,
}: {
  channel: DisplayedChannel;
  detail: ConnectionDetailLite | null;
  loading: boolean;
  loadError: string | null;
  onCheck: () => void;
  onConnect: (shop?: string) => void;
  onDisconnect: () => void;
  checking: boolean;
  disconnecting: boolean;
  redirecting: boolean;
}) {
  const meta = CHANNEL_META[channel];
  const Icon = meta.icon;
  const connected = detail?.connected ?? false;
  // Shopify's consent URL is per store, so it needs the store's domain first -- asked inline
  // in the card instead of a window.prompt (which some browsers suppress and which gives no
  // room to explain the expected format).
  const [askingShop, setAskingShop] = useState(false);
  const [shop, setShop] = useState(detail?.externalAccountId ?? "");
  const connectLabel = redirecting ? `${meta.title}へ移動中...` : connected ? "再接続" : "接続する";

  function handleConnectClick() {
    if (channel === "shopify") {
      setAskingShop(true);
      return;
    }
    onConnect();
  }

  return (
    <div className="connection-card">
      <div className="connection-card-head">
        <div className="connection-card-title">
          <Icon width={20} height={20} />
          <div>
            <h3>{meta.title}</h3>
            <span className="connection-card-subtitle">{meta.subtitle}</span>
          </div>
        </div>
        {detail && <StatusBadge state={detail.state} />}
      </div>

      {loading ? (
        <div className="connection-card-loading">確認中...</div>
      ) : !detail ? (
        <div className="connection-card-loading" role="alert">
          {loadError ?? "接続状況を取得できませんでした。"}
        </div>
      ) : (
        <dl className="connection-card-rows">
          <div>
            <dt>OAuth認証</dt>
            <dd>
              <Badge tone={connected ? "ok" : "error"}>{connected ? "有効" : "未接続"}</Badge>
            </dd>
          </div>
          {connected && detail.externalAccountId && (
            <div>
              <dt>接続先</dt>
              <dd>{detail.externalAccountId}</dd>
            </div>
          )}
          <div>
            <dt>トークン有効期限</dt>
            <dd>{expiresAtLabel(detail.expiresAt)}</dd>
          </div>
          <div>
            <dt>最終同期時刻</dt>
            <dd>{detail.lastSyncedAt ? relativeTime(detail.lastSyncedAt) : "同期履歴なし"}</dd>
          </div>
        </dl>
      )}

      {!loading && detail && !connected && !askingShop && (
        <p className="connection-card-hint">
          「接続する」を押すと{meta.title}の認証画面に移動します。許可するとこの画面に戻り、接続が完了します。
        </p>
      )}

      {askingShop && (
        <form
          className="connection-card-shop"
          onSubmit={(e) => {
            e.preventDefault();
            if (shop.trim()) onConnect(shop.trim());
          }}
        >
          <label htmlFor="shopify-shop-domain">Shopifyストアのドメイン</label>
          <input
            id="shopify-shop-domain"
            type="text"
            value={shop}
            onChange={(e) => setShop(e.target.value)}
            placeholder="my-store.myshopify.com"
            autoComplete="off"
            autoFocus
          />
          <div className="connection-card-actions">
            <button type="submit" disabled={!shop.trim() || redirecting}>
              {redirecting ? "Shopifyへ移動中..." : "Shopifyで認証する"}
            </button>
            <button type="button" className="secondary" onClick={() => setAskingShop(false)} disabled={redirecting}>
              やめる
            </button>
          </div>
        </form>
      )}

      {!askingShop && (
        <div className="connection-card-actions">
          <button type="button" className={connected ? "secondary" : undefined} onClick={handleConnectClick} disabled={redirecting || loading}>
            {connectLabel}
          </button>
          <button type="button" className="secondary" onClick={onCheck} disabled={checking}>
            {checking ? "確認中..." : "接続確認"}
          </button>
          {connected && (
            <button type="button" className="secondary" style={{ color: "var(--danger)" }} onClick={onDisconnect} disabled={disconnecting}>
              {disconnecting ? "解除中..." : "接続解除"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function ConnectionsTab() {
  const { notify } = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [connections, setConnections] = useState<ConnectionsResponseLite | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Keyed per-channel rather than one shared boolean -- a shared flag meant clicking
  // "接続確認" on BASE also disabled eBay's own button for the duration of the same load(),
  // which reads as a stuck/unresponsive button since nothing explains why.
  const [checkingChannel, setCheckingChannel] = useState<DisplayedChannel | null>(null);
  const [disconnecting, setDisconnecting] = useState<DisplayedChannel | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState<DisplayedChannel | null>(null);
  const [redirecting, setRedirecting] = useState<DisplayedChannel | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<ConnectionsResponseLite>("/admin/sync/connections");
      setConnections(res);
      setLoadError(null);
    } catch (err) {
      // Shown inside each card rather than leaving them on "確認中..." forever, which read as
      // a hang rather than a failure.
      setLoadError(describeConnectionsLoadError(err));
    } finally {
      setLoading(false);
      setCheckingChannel(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Back from a provider's consent screen: the OAuth callback redirects here with
  // ?oauth=<channel>&result=<outcome>. Show it once, then drop it from the URL so a reload
  // does not repeat the message.
  const oauthChannel = searchParams.get("oauth");
  const oauthResult = searchParams.get("result");
  useEffect(() => {
    const outcome = oauthResultMessage(oauthChannel, oauthResult);
    if (!outcome) return;
    notify(outcome.message, outcome.type);
    router.replace("/billing/?tab=connections");
  }, [oauthChannel, oauthResult, notify, router]);

  async function handleConnect(channel: DisplayedChannel, shop?: string) {
    setRedirecting(channel);
    try {
      const url = await fetchConnectUrl(channel, shop);
      // Same tab, not a popup: popups were blocked often enough to need a "open this URL by
      // hand" fallback, and the callback now brings the merchant straight back here.
      window.location.assign(url);
    } catch (err) {
      notify(describeConnectError(channel, err));
      setRedirecting(null);
    }
  }

  async function handleDisconnect(channel: DisplayedChannel) {
    setDisconnecting(channel);
    try {
      await apiPost(`/admin/oauth/${channel}/disconnect`);
      notify(`${CHANNEL_META[channel].title}の接続を解除しました。`, "success");
      setConfirmDisconnect(null);
      await load();
    } catch (err) {
      notify(`接続解除に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setDisconnecting(null);
    }
  }

  return (
    <div>
      <div className="channel-sync-connections">
        {DISPLAYED_CHANNELS.map((channel) => (
          <ConnectionRow
            key={channel}
            channel={channel}
            detail={connections?.[channel] ?? null}
            loading={loading}
            loadError={loadError}
            checking={checkingChannel === channel}
            disconnecting={disconnecting === channel}
            redirecting={redirecting === channel}
            onCheck={() => {
              setCheckingChannel(channel);
              void load();
            }}
            onConnect={(shop) => void handleConnect(channel, shop)}
            onDisconnect={() => setConfirmDisconnect(channel)}
          />
        ))}
      </div>

      {confirmDisconnect && (
        <Card style={{ marginTop: "1.25rem", maxWidth: 480 }}>
          <p style={{ margin: "0 0 0.75rem", fontSize: "0.85rem" }}>
            {CHANNEL_META[confirmDisconnect].title}
            の接続を解除すると、以降の同期・出品操作が行えなくなります。よろしいですか？
          </p>
          <div style={{ display: "flex", gap: "0.6rem" }}>
            <button type="button" className="secondary" onClick={() => setConfirmDisconnect(null)} style={{ flex: 1 }}>
              やめる
            </button>
            <button
              type="button"
              onClick={() => handleDisconnect(confirmDisconnect)}
              disabled={disconnecting !== null}
              style={{ flex: 1, background: "var(--danger)" }}
            >
              接続を解除する
            </button>
          </div>
        </Card>
      )}

      <Card style={{ marginTop: "1.25rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
          <PlugIcon width={18} height={18} />
          <h2 style={{ fontSize: "0.95rem", margin: 0 }}>外部サービスを追加</h2>
        </div>
        <p className="settings-disabled-note">
          このプラットフォームが対応する外部サービスは現在BASE・eBay・Shopifyの3つのみです。他サービスとの連携は未提供のため、追加ボタンは無効化しています。
        </p>
        <button
          type="button"
          className="secondary"
          disabled
          title="このプラットフォームが対応する外部サービスは現在BASE・eBay・Shopifyの3つのみです。他サービスとの連携は未提供です"
          style={{ marginTop: "0.75rem" }}
        >
          外部サービスを追加(未提供)
        </button>
      </Card>
    </div>
  );
}
