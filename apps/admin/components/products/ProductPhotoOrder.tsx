"use client";

import { useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import {
  baseReorderEndMessage,
  dropIndex,
  LONG_PRESS_MS,
  LONG_PRESS_SLOP_PX,
  movePhoto,
  movePhotoTo,
  progressPercent,
  type BaseReorderOutcome,
  type PhotoEditPlace,
} from "./photo-order";

export { photoEditPlace } from "./photo-order";

/**
 * V2 写真の並べ替え・削除: the product's photos in a list. A photo is moved by resting a finger
 * (or the mouse) on it until it lifts, then dragging it to its place; a quick swipe still scrolls
 * the page. 外す takes one out; at least one stays. A focused photo also moves with the up and
 * down arrow keys. Nothing changes until 保存.
 *
 * On a product that is on BASE, saving puts BASE's photos in the new order first, a few steps
 * per request (the screen keeps asking until BASE is done). If it stops part way (a closed tab,
 * a BASE error), the page shows 続ける and resumes where BASE is.
 */
export function ProductPhotoOrder({
  productId,
  images,
  place,
  ebayPublished,
  onSaved,
}: {
  productId: string;
  images: string[];
  place: PhotoEditPlace;
  ebayPublished: boolean;
  onSaved: (message: string, ok: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [order, setOrder] = useState<string[]>(images);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [unfinished, setUnfinished] = useState<string | null>(null);
  const onBase = place === "base" || place === "app_on_base";
  const listRef = useRef<HTMLOListElement>(null);
  const dragging = useRef<number | null>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);

  // While a photo is lifted, the finger moves the photo, not the page.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const hold = (e: TouchEvent) => {
      if (dragging.current !== null && e.cancelable) e.preventDefault();
    };
    list.addEventListener("touchmove", hold, { passive: false });
    return () => list.removeEventListener("touchmove", hold);
  }, [editing]);

  // A reorder of the BASE photos left unfinished earlier is offered to carry on.
  useEffect(() => {
    if (!onBase) return;
    let live = true;
    apiGet<{ reorder: { lastError: string | null } | null }>(`/admin/products/${productId}/photos/reorder`)
      .then((r) => {
        if (live && r.reorder) setUnfinished(r.reorder.lastError ?? "BASE の写真の入れ替えが途中で止まっています。");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [onBase, productId]);

  if (place === "none" || images.length === 0) return null;

  /** Keeps asking the server to carry the BASE reorder on until it is done or stops. */
  async function runBase(first: BaseReorderOutcome | null) {
    let outcome = first ?? (await apiPost<{ base: BaseReorderOutcome }>(`/admin/products/${productId}/photos/continue`)).base;
    for (let rounds = 0; outcome.status === "running" && rounds < 200; rounds++) {
      setProgress(outcome.progress);
      outcome = (await apiPost<{ base: BaseReorderOutcome }>(`/admin/products/${productId}/photos/continue`)).base;
    }
    if (outcome.status === "error") {
      setProgress(outcome.progress);
      setUnfinished(baseReorderEndMessage(outcome).text);
      return;
    }
    setProgress(null);
    setUnfinished(null);
    setEditing(false);
    const end = baseReorderEndMessage(outcome);
    onSaved(end.text, end.ok);
  }

  async function carryOn() {
    setSaving(true);
    setError(null);
    try {
      await runBase(null);
    } catch (err) {
      setUnfinished(apiErrorText(err));
    } finally {
      setSaving(false);
    }
  }

  if (unfinished !== null) {
    return (
      <div className="photo-order">
        <p className="product-edit-error">{unfinished}</p>
        {progress && <PhotoReorderProgress progress={progress} />}
        <p className="photo-order-help">終わるまで、BASE の写真が一時的に少なく見えることがあります。</p>
        <div className="photo-order-buttons">
          <button type="button" disabled={saving} onClick={() => void carryOn()}>
            {saving ? "入れ替え中..." : "続ける"}
          </button>
        </div>
      </div>
    );
  }

  const changed = JSON.stringify(order) !== JSON.stringify(images);
  const removed = images.length - order.length;

  function endPress() {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    dragging.current = null;
    setDragIndex(null);
  }

  function onPointerDown(e: React.PointerEvent<HTMLLIElement>, index: number) {
    if (saving || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    endPress();
    const item = e.currentTarget;
    const pointerId = e.pointerId;
    press.current = {
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        dragging.current = index;
        setDragIndex(index);
        try {
          item.setPointerCapture(pointerId);
        } catch {
          // The finger already left: nothing to follow.
        }
        navigator.vibrate?.(15);
      }, LONG_PRESS_MS),
    };
  }

  function onPointerMove(e: React.PointerEvent<HTMLLIElement>) {
    if (!press.current) return;
    const from = dragging.current;
    if (from === null) {
      // Moved before the photo lifted: a scroll, not a move.
      if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > LONG_PRESS_SLOP_PX) endPress();
      return;
    }
    const items = Array.from(listRef.current?.children ?? []) as HTMLElement[];
    const mids = items.map((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2;
    });
    const to = dropIndex(mids, from, e.clientY);
    if (to !== from) {
      setOrder((o) => movePhotoTo(o, from, to));
      dragging.current = to;
      setDragIndex(to);
    }
    // Near the top or bottom of the screen, the page follows the finger.
    if (e.clientY < 70) window.scrollBy(0, -14);
    else if (e.clientY > window.innerHeight - 70) window.scrollBy(0, 14);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLLIElement>, index: number) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    setOrder((o) => movePhoto(o, index, e.key === "ArrowUp" ? -1 : 1));
  }

  async function save() {
    const confirmText = onBase
      ? `BASE${ebayPublished ? " と eBay" : ""} の商品ページの写真を、この並びに入れ替えます。終わるまでの数十秒ほど、BASE の写真が一時的に少なく見えます。よろしいですか?`
      : ebayPublished
        ? "eBay の商品ページの写真を、この並びに書き換えます。よろしいですか?"
        : null;
    if (confirmText && !window.confirm(confirmText)) return;
    setSaving(true);
    setError(null);
    try {
      const r = await apiPost<{ ebay?: { status: "queued" | "not_listed" }; base?: BaseReorderOutcome }>(`/admin/products/${productId}/photos`, {
        seen: images,
        images: order,
      });
      if (r.base) {
        await runBase(r.base);
        return;
      }
      setEditing(false);
      onSaved(r.ebay?.status === "queued" ? "写真の並びを保存しました。eBay にも送りました(反映まで数分かかります)。" : "写真の並びを保存しました。", true);
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        className="secondary photo-order-open"
        onClick={() => {
          setOrder(images);
          setError(null);
          setEditing(true);
        }}
      >
        写真の並べ替え・削除
      </button>
    );
  }

  return (
    <div className="photo-order">
      <p className="photo-order-help">写真を長押しすると持ち上がります。そのまま指を動かして、置きたい場所で離してください。いらない写真は「外す」を押してください。1枚目が一覧に出る写真です。写真の追加はここではできません。</p>
      <ol ref={listRef} className="photo-order-list" onContextMenu={(e) => e.preventDefault()}>
        {order.map((src, i) => (
          <li
            key={src}
            className={dragIndex === i ? "photo-order-item dragging" : "photo-order-item"}
            tabIndex={0}
            aria-label={`${i + 1}枚目の写真。長押しして動かすか、上下の矢印キーで移動できます`}
            onPointerDown={(e) => onPointerDown(e, i)}
            onPointerMove={onPointerMove}
            onPointerUp={endPress}
            onPointerCancel={endPress}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <img src={src} alt="" draggable={false} loading="lazy" decoding="async" />
            <span className="photo-order-no">{i === 0 ? "1枚目(メイン)" : `${i + 1}枚目`}</span>
            <span className="photo-order-grip" aria-hidden="true">
              ⠿
            </span>
            <button type="button" className="ghost" disabled={order.length === 1 || saving || dragIndex !== null} onClick={() => setOrder(order.filter((_, j) => j !== i))}>
              外す
            </button>
          </li>
        ))}
      </ol>
      {removed > 0 && <p className="photo-order-help">{removed}枚を外します。外した写真は、あとから戻せません。</p>}
      {error && <p className="product-edit-error">{error}</p>}
      {saving && progress && <PhotoReorderProgress progress={progress} />}
      <div className="photo-order-buttons">
        <button type="button" disabled={!changed || saving} onClick={() => void save()}>
          {saving ? (onBase ? "BASE の写真を入れ替え中..." : "保存中...") : "この並びで保存"}
        </button>
        <button type="button" className="ghost" disabled={saving} onClick={() => setEditing(false)}>
          やめる
        </button>
      </div>
    </div>
  );
}

function PhotoReorderProgress({ progress }: { progress: { done: number; total: number } }) {
  const percent = progressPercent(progress);
  return (
    <div className="photo-order-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className="photo-order-progress-bar" style={{ width: `${percent}%` }} />
      <span>
        BASE の写真を入れ替えています({progress.done} / {progress.total})。この画面を閉じても、あとで続きから再開できます。
      </span>
    </div>
  );
}
