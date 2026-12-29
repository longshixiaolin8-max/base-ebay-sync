/**
 * V2 直接出品: where the seller's new photos wait until BASE has copied them (Supabase Storage,
 * part of the existing free Supabase project; no new service).
 *
 * - The bucket is private. The browser uploads straight to it with a one-time signed upload
 *   URL, so photo bytes never pass through the Worker (no CPU, no subrequests spent on them).
 * - BASE is given a signed download URL valid for SIGNED_READ_SECONDS. Once BASE has its own
 *   copy the stored files are deleted, so the bucket only ever holds unfinished listings.
 * - Paths are `<tenantId>/<listingId>/<random>.jpg`: a listing only ever names photos under
 *   its own tenant and listing (ownsPhotoPath), so one shop can never point at another's.
 */
import { LISTING_PHOTO_MAX_BYTES } from "@ai-ec/core";
import { supabaseAdmin } from "./auth.js";

export const LISTING_PHOTO_BUCKET = "listing-photos";
export const SIGNED_READ_SECONDS = 60 * 60;

export interface PhotoUploadSlot {
  path: string;
  /** For the browser's supabase.storage.uploadToSignedUrl(path, token, file). */
  token: string;
  signedUrl: string;
}

export interface PhotoStorage {
  createUploadSlots(paths: string[]): Promise<PhotoUploadSlot[]>;
  /** One signed read URL per path, same order; null for a photo that is not there.
   *  Valid for `seconds` (default SIGNED_READ_SECONDS). */
  signedReadUrls(paths: string[], seconds?: number): Promise<Array<string | null>>;
  /** The stored file, or null when it is not there. For sending a photo on to a channel
   *  that takes the file itself (eBay's picture upload). */
  download(path: string): Promise<Uint8Array | null>;
  remove(paths: string[]): Promise<void>;
  /**
   * Removes every photo under a listing's folder (photoPathPrefix), including ones uploaded
   * but never saved on the listing.
   */
  removeFolder(prefix: string): Promise<void>;
}

export function photoPathPrefix(tenantId: string, listingId: string): string {
  return `${tenantId}/${listingId}/`;
}

/** True when `path` is a photo of this tenant's listing, as this service names them. */
export function ownsPhotoPath(tenantId: string, listingId: string, path: string): boolean {
  const prefix = photoPathPrefix(tenantId, listingId);
  return path.startsWith(prefix) && /^[A-Za-z0-9-]+\.jpg$/.test(path.slice(prefix.length));
}

export function newPhotoPath(tenantId: string, listingId: string): string {
  return `${photoPathPrefix(tenantId, listingId)}${crypto.randomUUID()}.jpg`;
}

let bucketReady = false;

/** Supabase Storage, through the service-role client (server side only). */
export function supabasePhotoStorage(): PhotoStorage {
  const bucket = () => supabaseAdmin().storage.from(LISTING_PHOTO_BUCKET);

  async function ensureBucket(): Promise<void> {
    if (bucketReady) return;
    const storage = supabaseAdmin().storage;
    const { data, error } = await storage.getBucket(LISTING_PHOTO_BUCKET);
    const settings = { public: false, fileSizeLimit: LISTING_PHOTO_MAX_BYTES, allowedMimeTypes: ["image/jpeg"] };
    if (data && data.file_size_limit !== LISTING_PHOTO_MAX_BYTES) {
      // Made with another limit. Photos go on either way: the old limit held until now.
      const updated = await storage.updateBucket(LISTING_PHOTO_BUCKET, settings);
      if (updated.error) console.error("photo storage: size limit not updated", updated.error.message);
    }
    if (error) {
      const created = await storage.createBucket(LISTING_PHOTO_BUCKET, settings);
      if (created.error && !/exist/i.test(created.error.message)) throw new Error(`photo storage unavailable: ${created.error.message}`);
    }
    bucketReady = true;
  }

  return {
    async createUploadSlots(paths) {
      await ensureBucket();
      const slots: PhotoUploadSlot[] = [];
      for (const path of paths) {
        const { data, error } = await bucket().createSignedUploadUrl(path);
        if (error) throw new Error(`photo upload could not be prepared: ${error.message}`);
        slots.push({ path, token: data.token, signedUrl: data.signedUrl });
      }
      return slots;
    },
    async signedReadUrls(paths, seconds = SIGNED_READ_SECONDS) {
      if (paths.length === 0) return [];
      const { data, error } = await bucket().createSignedUrls(paths, seconds);
      if (error) throw new Error(`photo links could not be made: ${error.message}`);
      return paths.map((p) => {
        const entry = data.find((d) => d.path === p);
        return entry && !entry.error ? (entry.signedUrl ?? entry.signedURL) : null;
      });
    },
    async download(path) {
      const { data, error } = await bucket().download(path);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
    async remove(paths) {
      if (paths.length === 0) return;
      const { error } = await bucket().remove(paths);
      if (error) throw new Error(`photos could not be removed: ${error.message}`);
    },
    async removeFolder(prefix) {
      const folder = prefix.replace(/\/$/, "");
      // A listing holds at most NEW_LISTING_MAX_PHOTOS saved photos; 100 also covers retries.
      const { data, error } = await bucket().list(folder, { limit: 100 });
      if (error) throw new Error(`photos could not be listed: ${error.message}`);
      const paths = (data ?? []).filter((f) => f.id !== null).map((f) => `${folder}/${f.name}`);
      if (paths.length === 0) return;
      const removed = await bucket().remove(paths);
      if (removed.error) throw new Error(`photos could not be removed: ${removed.error.message}`);
    },
  };
}
