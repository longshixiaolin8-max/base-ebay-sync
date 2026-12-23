"use client";

import { useState } from "react";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { movePhoto, type PhotoEditPlace } from "./photo-order";

export { photoEditPlace } from "./photo-order";

/**
 * V2 写真の並べ替え・削除: the product's photos in a list the seller reorders with buttons (no
 * dragging, so it works the same on a phone), one removable at a time, at least one kept.
 * Nothing changes until 保存.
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

  if (place === "none" || images.length === 0) return null;
  if (place === "base") {
    return <p className="photo-order-note">写真の並べ替え・削除は BASE で行ってください。数分で取り込まれ、eBay にも反映されます。</p>;
  }
  if (place === "app_on_base") {
    return <p className="photo-order-note">BASE にも出品している商品の写真の並べ替え・削除には、まだ対応していません。</p>;
  }

  const changed = JSON.stringify(order) !== JSON.stringify(images);
  const removed = images.length - order.length;

  async function save() {
    if (ebayPublished && !window.confirm("eBay の商品ページの写真を、この並びに書き換えます。よろしいですか?")) return;
    setSaving(true);
    setError(null);
    try {
      const r = await apiPost<{ ebay: { status: "queued" | "not_listed" } }>(`/admin/products/${productId}/photos`, { seen: images, images: order });
      setEditing(false);
      onSaved(r.ebay.status === "queued" ? "写真の並びを保存しました。eBay にも送りました(反映まで数分かかります)。" : "写真の並びを保存しました。", true);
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
      <p className="photo-order-help">1枚目が一覧に出る写真です。矢印で順番を変え、いらない写真は「外す」を押してください。写真の追加はここではできません。</p>
      <ol className="photo-order-list">
        {order.map((src, i) => (
          <li key={src} className="photo-order-item">
            <img src={src} alt={`${i + 1}枚目`} loading="lazy" decoding="async" />
            <span className="photo-order-no">{i === 0 ? "1枚目(メイン)" : `${i + 1}枚目`}</span>
            <span className="photo-order-actions">
              <button type="button" className="ghost" disabled={i === 0 || saving} onClick={() => setOrder(movePhoto(order, i, -1))} aria-label={`${i + 1}枚目を前へ`}>
                ←
              </button>
              <button type="button" className="ghost" disabled={i === order.length - 1 || saving} onClick={() => setOrder(movePhoto(order, i, 1))} aria-label={`${i + 1}枚目を後ろへ`}>
                →
              </button>
              <button type="button" className="ghost" disabled={order.length === 1 || saving} onClick={() => setOrder(order.filter((_, j) => j !== i))}>
                外す
              </button>
            </span>
          </li>
        ))}
      </ol>
      {removed > 0 && <p className="photo-order-help">{removed}枚を外します。外した写真は、あとから戻せません。</p>}
      {error && <p className="product-edit-error">{error}</p>}
      <div className="photo-order-buttons">
        <button type="button" disabled={!changed || saving} onClick={() => void save()}>
          {saving ? "保存中..." : "この並びで保存"}
        </button>
        <button type="button" className="ghost" disabled={saving} onClick={() => setEditing(false)}>
          やめる
        </button>
      </div>
    </div>
  );
}
