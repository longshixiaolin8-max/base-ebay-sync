import { photoAddProblem } from "../components/products/photo-add";
import { apiErrorText } from "./api-error-text";
import { againCanHelp } from "./autosave";
import type { UploadSlot } from "./new-listing";
import type { ChosenPhoto } from "./photo-send";

/** What adding photos to a product goes through (the browser, the storage and the server; replaced in tests). */
export interface PhotoAddPorts {
  slots(count: number): Promise<UploadSlot[]>;
  shrink(file: Blob): Promise<Blob>;
  /** As uploadPhoto: false when the place no longer takes it, throws when trying again can help. */
  upload(slot: UploadSlot, blob: Blob): Promise<boolean>;
  add(seen: string[], path: string): Promise<{ images: string[]; ebay: "queued" | "not_listed" }>;
  /** The product's photos on the server now. */
  photosNow(): Promise<string[]>;
}

/** A run that stopped part way. The photos are kept: taken with the camera, they may be nowhere else on the phone. */
export interface PhotoStop {
  productId: string;
  text: string;
  rest: ChosenPhoto[];
  /** The product's photos when it stopped. */
  seen: string[];
  /** The first of `rest` was sent and no clear answer came: it may be in already. */
  unsure: boolean;
}

export interface PhotoRun {
  added: number;
  queued: boolean;
  images: string[];
  stop: Pick<PhotoStop, "rest" | "seen" | "unsure"> | null;
  problem: string | null;
}

const SEND_FAILED = "写真を送れませんでした。電波の状態を確かめて、もう一度お試しください。";
const LOST = "通信が途切れました。この写真が入ったかどうかは、もう一度足すときに確かめるので、2枚になることはありません。";
const CANNOT_TELL = "写真がほかでも変わったため、途切れた1枚が入ったか分かりません。その1枚は送らないので、いまの写真を見て、足りなければあとで選び直してください。";

/** Not to be sent again: the server will not have this photo (too small, not readable), or BASE has it already. */
const doneWith = (err: unknown) => err instanceof Error && /"(invalid_edit|photo_on_base)"/.test(err.message);
/** No clear answer, from this server or (photo_not_added) from BASE. */
const inDoubt = (err: unknown) => againCanHelp(err) || (err instanceof Error && err.message.includes('"photo_not_added"'));

/** Adds the photos one after another; `before` is the stop this goes on from. */
export async function runPhotoAdd(
  ports: PhotoAddPorts,
  photos: ChosenPhoto[],
  images: string[],
  before: Pick<PhotoStop, "seen" | "unsure"> | null,
  step: (text: string) => void,
): Promise<PhotoRun> {
  let rest = [...photos];
  let seen = before?.seen ?? images;
  let added = 0;
  let queued = false;
  let unsure = before?.unsure ?? false;
  const end = (problem: string | null): PhotoRun => ({ added, queued, images: seen, stop: problem === null ? null : { rest, seen, unsure }, problem });

  if (before) {
    step("いまの写真を確かめています…");
    let now: string[];
    try {
      now = await ports.photosNow();
    } catch (err) {
      return end(apiErrorText(err));
    }
    if (unsure && !same(now, seen)) {
      const oneMore = now.length === seen.length + 1 && same(now.slice(0, -1), seen);
      seen = now;
      unsure = false;
      rest = rest.slice(1);
      if (!oneMore) return end(CANNOT_TELL); // only that one is let go
      added = 1;
    }
    seen = now;
    const problem = photoAddProblem(seen.length, rest.length);
    if (problem && rest.length > 0) return end(problem);
  }

  const total = rest.length;
  try {
    // Places are counted against the month: only for the photos without one.
    const placeless = rest.filter((p) => !p.slot);
    if (placeless.length > 0) {
      step("写真を準備しています…");
      const slots = await ports.slots(placeless.length);
      placeless.forEach((p, i) => (p.slot = slots[i]));
    }
  } catch (err) {
    return end(apiErrorText(err));
  }
  while (rest.length > 0) {
    const photo = rest[0]!;
    const n = total - rest.length + 1;
    step(`写真を足しています(${n} / ${total})。この画面を閉じないでください。`);
    try {
      photo.small ??= await ports.shrink(photo.file);
    } catch {
      rest = rest.slice(1);
      return end(`${n}枚目の写真を読み取れませんでした。別の写真を選んでください。`);
    }
    const slot = photo.slot!;
    try {
      if (!(await ports.upload(slot, photo.small))) {
        photo.slot = undefined; // a place lasts two hours: the next try asks for another
        return end(SEND_FAILED);
      }
    } catch {
      return end(SEND_FAILED);
    }
    try {
      const r = await ports.add(seen, slot.path);
      seen = r.images;
      queued ||= r.ebay === "queued";
      added += 1;
      rest = rest.slice(1);
      unsure = false;
    } catch (err) {
      if (doneWith(err)) {
        rest = rest.slice(1);
        unsure = false;
      } else unsure ||= inDoubt(err); // once in doubt, a later refusal does not settle it
      const lost = againCanHelp(err) && typeof (err as { status?: unknown }).status !== "number";
      return end(lost ? LOST : apiErrorText(err));
    }
  }
  return end(null);
}

const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
