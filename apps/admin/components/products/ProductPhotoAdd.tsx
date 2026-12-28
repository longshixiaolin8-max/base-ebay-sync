"use client";

import { useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/api-client";
import { shrinkPhoto, uploadPhoto, type UploadSlot } from "@/lib/new-listing";
import { type PhotoStop, runPhotoAdd } from "@/lib/photo-add-run";
import type { ChosenPhoto } from "@/lib/photo-send";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { photoAddEnd, photoAddProblem, photoAddSites } from "./photo-add";
import type { PhotoEditPlace } from "./photo-order";

/** How a run ended: `message` when everything went in, `stop` when not. */
export interface PhotoAddEnd {
  added: number;
  /** The product's photos now. */
  images: string[];
  message: string | null;
  stop: PhotoStop | null;
}

/**
 * V2 写真の追加: photos chosen on the phone go after the ones the product has, one at a time
 * (shrunk here, uploaded straight to storage, then put on BASE and eBay by the server). What
 * went in stays in when a later one stops, and the rest can be sent again without choosing them anew.
 */
export function ProductPhotoAdd({
  productId,
  images,
  place,
  ebayPublished,
  stop,
  onEnd,
}: {
  productId: string;
  images: string[];
  place: PhotoEditPlace;
  ebayPublished: boolean;
  /** What stopped the last run part way, with its photos: kept by the page, which draws this anew while it reloads. */
  stop: PhotoStop | null;
  onEnd: (end: PhotoAddEnd) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rest = stop?.rest.length ?? 0;
  useUnsavedGuard(step !== null || rest > 0);
  if (place === "none") return null;

  const sites = photoAddSites(place, ebayPublished);

  function choose(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (input.current) input.current.value = "";
    if (files.length === 0) return;
    const problem = photoAddProblem(images.length, files.length);
    setError(problem);
    if (problem) return;
    if (sites && !window.confirm(`選んだ写真${files.length}枚を、${sites} の商品ページの写真の最後に足します。よろしいですか?`)) return;
    void run(files.map((file, i) => ({ key: `${i}`, file })), null);
  }

  function sendRest(s: PhotoStop) {
    if (sites && !window.confirm(`残りの写真${rest}枚を、${sites} の商品ページの写真の最後に足します。よろしいですか?`)) return;
    void run(s.rest, s);
  }

  function discard() {
    if (window.confirm(`まだ足していない写真${rest}枚を、足さずにやめます。よろしいですか?`)) onEnd({ added: 0, images, message: null, stop: null });
  }

  async function run(photos: ChosenPhoto[], before: PhotoStop | null) {
    setError(null);
    setStep("写真を準備しています…");
    const r = await runPhotoAdd(
      {
        slots: async (count) => (await apiPost<{ slots: UploadSlot[] }>(`/admin/products/${productId}/photos/slots`, { count })).slots,
        shrink: shrinkPhoto,
        upload: uploadPhoto,
        add: (seen, path) => apiPost(`/admin/products/${productId}/photos/add`, { seen, path }),
        photosNow: async () => (await apiGet<{ product: { images: string[] } }>(`/admin/products/${productId}`)).product.images,
      },
      photos,
      images,
      before,
      setStep,
    );
    setStep(null);
    const said = photoAddEnd(r.added, photos.length, r.queued, r.problem);
    onEnd({ added: r.added, images: r.images, message: said.ok ? said.text : null, stop: r.stop && { productId, text: said.text, ...r.stop } });
  }

  return (
    <div className="photo-add">
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => choose(e.target.files)} aria-label="足す写真を選ぶ" />
      {step === null && (error ?? stop?.text) && (
        <p className="product-edit-error" role="alert">
          {error ?? stop?.text}
        </p>
      )}
      {stop && rest > 0 ? (
        <div className="photo-add-again">
          <button type="button" disabled={step !== null} onClick={() => sendRest(stop)}>
            残りの{rest}枚を足す
          </button>
          <button type="button" className="secondary" disabled={step !== null} onClick={discard}>
            足さずにやめる
          </button>
        </div>
      ) : (
        <button type="button" className="secondary photo-order-open" disabled={step !== null} onClick={() => input.current?.click()}>
          写真を足す
        </button>
      )}
      {step && (
        <p className="photo-order-help" role="status">
          {step}
        </p>
      )}
    </div>
  );
}
