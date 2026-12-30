"use client";

import { useCallback, useEffect, useState } from "react";
import { LoadFailed } from "@/components/Skeleton";
import { apiErrorText, ApiError, apiGet, apiPost } from "@/lib/api-client";
import { BACKUP_EVERY_DAYS, backupIsOld, buildBackup, packBackup } from "@/lib/backup-file";
import { relativeTime } from "@/lib/format";
import { japanDate } from "@/lib/japan-date";

/** 控えの保存 (operator only): the whole database as one file on this device. */
export function BackupPanel() {
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "failed" | "forbidden" | "ok">("loading");
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setState("loading");
    try {
      setLastSavedAt((await apiGet<{ lastSavedAt: string | null }>("/admin/ops/backup")).lastSavedAt);
      setState("ok");
    } catch (err) {
      setState(err instanceof ApiError && err.status === 403 ? "forbidden" : "failed");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    setResult(null);
    setProgress("読み込んでいます…");
    try {
      const { parts, rows } = await buildBackup(apiGet, (done, all) => setProgress(`読み込んでいます(${done + 1}/${all})…`));
      const { blob, extension } = await packBackup(parts);
      const name = `base-ebay-sync-backup-${japanDate()}.${extension}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      // Safari はすぐに消すと保存できない。
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setResult({ ok: true, text: `${rows.toLocaleString("ja-JP")}件のデータを「${name}」に書き出しました。ダウンロードのフォルダにあることを確かめてください。` });
      await apiPost("/admin/ops/backup", { rows }).then(
        () => setLastSavedAt(new Date().toISOString()),
        () => undefined, // ファイルはできている。日付が古いままでも、もう一度保存するだけ。
      );
    } catch (err) {
      setResult({ ok: false, text: `控えを保存できませんでした。ファイルはできていません。もう一度押してください。(${apiErrorText(err)})` });
    } finally {
      setProgress(null);
    }
  }

  if (state === "forbidden") return null;
  return (
    <div className="table-wrapper ops-money">
      <h2>データの控え</h2>
      {state === "failed" ? (
        <LoadFailed onRetry={() => void load()} />
      ) : state === "loading" ? (
        <p>読み込み中…</p>
      ) : (
        <>
          <p>
            前回の保存: <strong>{lastSavedAt ? relativeTime(lastSavedAt) : "まだありません"}</strong>{" "}
            {backupIsOld(lastSavedAt, Date.now()) && <span className="badge error">そろそろ保存してください</span>}
          </p>
          <p className="page-lead">
            全部のお店の商品・英語の文・注文・設定を、1つのファイルにしてこの端末に保存します。{BACKUP_EVERY_DAYS}
            日に1回が目安です。お客様の情報が入るので、ほかの人が見られる場所に置いたり、送ったりしないでください。写真とログインのパスワードは入りません。
          </p>
          <button type="button" onClick={() => void save()} disabled={progress !== null}>
            {progress ?? "控えを保存する"}
          </button>
          {result && (
            <p role="status" style={{ color: result.ok ? undefined : "var(--danger, #b91c1c)", overflowWrap: "anywhere" }}>
              {result.text}
            </p>
          )}
        </>
      )}
    </div>
  );
}
