/**
 * The plan's monthly photo allowance (maxPhotoUploadsPerMonth). Every photo a seller sends through
 * this service needs an upload slot, and each slot takes one file, so counting slots as they are
 * given out is a ceiling no screen or direct call can go around.
 *
 * A photo that then fails on the way, or is taken off the listing, stays counted: whether its bytes
 * travelled cannot be known here. Only slots that could not be made are given back.
 */
import { getPlanLimits } from "@ai-ec/core";
import { type Database, getMonthlyPhotoUploadCount, getTenantBillingStatus, releasePhotoUploads, tryReservePhotoUploads } from "@ai-ec/db";
import type { PhotoStorage, PhotoUploadSlot } from "@ai-ec/lambda-shared";

export interface PhotoQuotaDeps {
  db: Database;
  tenantId: string;
  storage: Pick<PhotoStorage, "createUploadSlots">;
}

export function photoQuotaMessage(limit: number, used: number, wanted: number): string {
  const left = Math.max(0, limit - used);
  const now = left === 0 ? "今月の分は使い切りました" : `今月はあと${left.toLocaleString("en-US")}枚です(${wanted}枚選ばれています)`;
  return `ご利用のプランでは、このサービスから送れる写真は月${limit.toLocaleString("en-US")}枚までです。${now}。来月1日になると、また送れます。`;
}

/** Upload slots for `paths`, counted against the month first. Over it, nothing is counted or made. */
export async function countedUploadSlots(deps: PhotoQuotaDeps, paths: string[], refuse: (message: string) => Error): Promise<PhotoUploadSlot[]> {
  const { db, tenantId } = deps;
  const now = new Date();
  const limit = getPlanLimits((await getTenantBillingStatus(db, tenantId))?.plan ?? "standard").maxPhotoUploadsPerMonth;
  if (!(await tryReservePhotoUploads(db, tenantId, paths.length, limit, now))) {
    throw refuse(photoQuotaMessage(limit, await getMonthlyPhotoUploadCount(db, tenantId, now), paths.length));
  }
  try {
    return await deps.storage.createUploadSlots(paths);
  } catch (err) {
    await releasePhotoUploads(db, tenantId, paths.length, now);
    throw err;
  }
}
