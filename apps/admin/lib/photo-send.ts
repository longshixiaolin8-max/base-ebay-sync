import { inBatches, shrinkPhoto, uploadPhoto, type UploadSlot } from "./new-listing";

/** One chosen photo, kept until it is through: taken with the camera, it may be nowhere else on the phone. */
export interface ChosenPhoto {
  key: string;
  file: Blob;
  /** Made smaller already: sending again does not lose quality again. */
  small?: Blob;
  /** Its place in the storage. Places are counted against the month, so sending again uses the same one. */
  slot?: UploadSlot;
}
export type PhotoEnd = { state: "ready"; path: string } | { state: "failed" } | { state: "unreadable" };

/**
 * Sends photos, a few at a time, and says how each one ended. Throws only when no place could be
 * had for the new ones; then none of them was sent, and those that had a place were.
 */
export async function sendPhotos(photos: ChosenPhoto[], takeSlots: (count: number) => Promise<UploadSlot[]>, ended: (key: string, end: PhotoEnd) => void): Promise<void> {
  const send = (list: ChosenPhoto[]) => inBatches(list, 3, async (p) => ended(p.key, await sendOne(p)));
  const placeless = photos.filter((p) => !p.slot);
  const placed = send(photos.filter((p) => p.slot));
  if (placeless.length > 0) {
    let slots: UploadSlot[];
    try {
      slots = await takeSlots(placeless.length);
    } catch (err) {
      await placed;
      throw err;
    }
    placeless.forEach((p, i) => (p.slot = slots[i]));
    await send(placeless);
  }
  await placed;
}

async function sendOne(p: ChosenPhoto): Promise<PhotoEnd> {
  try {
    p.small ??= await shrinkPhoto(p.file);
  } catch {
    return { state: "unreadable" };
  }
  const slot = p.slot!;
  try {
    const kept = await uploadPhoto(slot, p.small);
    if (kept) return { state: "ready", path: slot.path };
    p.slot = undefined; // refused there (a place lasts two hours): the next try asks for another
  } catch {
    // no connection, or the storage had a bad moment: the place is still good
  }
  return { state: "failed" };
}

export function photosHeldBack(failed: number, unreadable: number): string | null {
  const lines = [
    failed > 0 ? `まだ送れていない写真が${failed}枚あります。電波の状態を確かめて、「もう一度送る」を押してください。` : "",
    unreadable > 0 ? `読み取れない写真が${unreadable}枚あります。×で外して、別の写真を選んでください。` : "",
  ];
  return lines.join("") || null;
}
