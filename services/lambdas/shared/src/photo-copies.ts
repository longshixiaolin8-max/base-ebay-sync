/**
 * V2 写真の並べ替え・削除 on BASE: copies of the photos to put back, kept while BASE's photos are
 * being taken out and added again in the new order (BASE may stop serving a photo it deleted).
 * A private bucket of the existing free Supabase project, separate from the listing photos
 * because BASE photos can be png or gif too. Emptied when the reorder is done.
 */
import { supabaseAdmin } from "./auth.js";

export const PHOTO_COPY_BUCKET = "photo-reorder-copies";
/** BASE keeps photos up to 4 MB (items/add_image); some headroom for older ones. */
export const PHOTO_COPY_MAX_BYTES = 8 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/gif"] as const;

export interface PhotoCopies {
  /** Stores one copy. */
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** A link BASE can fetch the copy from, or null when it is not there. */
  link(path: string): Promise<string | null>;
  /** Removes every copy of one reorder. */
  removeAll(paths: string[]): Promise<void>;
}

/** A reorder's copies live under `<tenantId>/<changeId>/`. */
export function photoCopyPath(tenantId: string, changeId: string, index: number, contentType: string): string {
  const ext = contentType === "image/png" ? "png" : contentType === "image/gif" ? "gif" : "jpg";
  return `${tenantId}/${changeId}/${index}.${ext}`;
}

/** The photo's type from its first bytes (what BASE accepts), or null for anything else. */
export function photoType(bytes: Uint8Array): (typeof TYPES)[number] | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  return null;
}

let bucketReady = false;

export function supabasePhotoCopies(): PhotoCopies {
  const bucket = () => supabaseAdmin().storage.from(PHOTO_COPY_BUCKET);
  async function ensureBucket(): Promise<void> {
    if (bucketReady) return;
    const storage = supabaseAdmin().storage;
    const { error } = await storage.getBucket(PHOTO_COPY_BUCKET);
    if (error) {
      const created = await storage.createBucket(PHOTO_COPY_BUCKET, { public: false, fileSizeLimit: PHOTO_COPY_MAX_BYTES, allowedMimeTypes: [...TYPES] });
      if (created.error && !/exist/i.test(created.error.message)) throw new Error(`photo copies unavailable: ${created.error.message}`);
    }
    bucketReady = true;
  }
  return {
    async put(path, bytes, contentType) {
      await ensureBucket();
      const { error } = await bucket().upload(path, bytes, { contentType, upsert: true });
      if (error) throw new Error(`photo copy could not be stored: ${error.message}`);
    },
    async link(path) {
      const { data, error } = await bucket().createSignedUrl(path, 60 * 60);
      if (error || !data) return null;
      return data.signedUrl;
    },
    async removeAll(paths) {
      if (paths.length === 0) return;
      const { error } = await bucket().remove(paths);
      if (error) throw new Error(`photo copies could not be removed: ${error.message}`);
    },
  };
}
