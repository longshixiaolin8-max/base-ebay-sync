"use client";

import { useRef, useState } from "react";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { shrinkPhoto, uploadPhoto, type UploadSlot } from "@/lib/new-listing";
import { photoAddEnd, photoAddProblem, photoAddSites } from "./photo-add";
import type { PhotoEditPlace } from "./photo-order";

/**
 * V2 写真の追加: photos chosen on the phone go after the ones the product has, one at a time
 * (shrunk here, uploaded straight to storage, then put on BASE and eBay by the server). What
 * went in stays in when a later one stops.
 */
export function ProductPhotoAdd({
  productId,
  images,
  place,
  ebayPublished,
  stopped: stoppedBefore,
  onSaved,
}: {
  productId: string;
  images: string[];
  place: PhotoEditPlace;
  ebayPublished: boolean;
  /** What stopped the last run part way, kept by the page while it reloads. */
  stopped: string | null;
  /** `images`: the product's photos now. */
  onSaved: (message: string, ok: boolean, images: string[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (place === "none") return null;

  async function add(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (input.current) input.current.value = "";
    if (files.length === 0) return;
    const problem = photoAddProblem(images.length, files.length);
    setError(problem);
    if (problem) return;
    const sites = photoAddSites(place, ebayPublished);
    if (sites && !window.confirm(`選んだ写真${files.length}枚を、${sites} の商品ページの写真の最後に足します。よろしいですか?`)) return;

    let seen = images;
    let added = 0;
    let queued = false;
    let stopped: string | null = null;
    try {
      setStep("写真を準備しています…");
      const { slots } = await apiPost<{ slots: UploadSlot[] }>(`/admin/products/${productId}/photos/slots`, { count: files.length });
      for (const [i, file] of files.entries()) {
        setStep(`写真を足しています(${i + 1} / ${files.length})。この画面を閉じないでください。`);
        const blob = await shrinkPhoto(file).catch(() => null);
        if (!blob) throw new Error(`${i + 1}枚目の写真を読み取れませんでした。別の写真を選んでください。`);
        if (!(await uploadPhoto(slots[i]!, blob).catch(() => false))) throw new Error("写真を送れませんでした。電波の状態を確かめて、もう一度お試しください。");
        const r = await apiPost<{ images: string[]; ebay: "queued" | "not_listed" }>(`/admin/products/${productId}/photos/add`, { seen, path: slots[i]!.path });
        seen = r.images;
        queued ||= r.ebay === "queued";
        added += 1;
      }
    } catch (err) {
      stopped = apiErrorText(err);
    }
    setStep(null);
    const end = photoAddEnd(added, files.length, queued, stopped);
    // With photos added the page shows them (and hands the message back).
    if (added > 0) onSaved(end.text, end.ok, seen);
    else setError(end.text);
  }

  return (
    <div className="photo-add">
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => void add(e.target.files)} aria-label="足す写真を選ぶ" />
      <button type="button" className="secondary photo-order-open" disabled={step !== null} onClick={() => input.current?.click()}>
        写真を足す
      </button>
      {step && (
        <p className="photo-order-help" role="status">
          {step}
        </p>
      )}
      {step === null && (error ?? stoppedBefore) && <p className="product-edit-error">{error ?? stoppedBefore}</p>}
    </div>
  );
}
