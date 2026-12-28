import { createHash } from "node:crypto";
import type { ExternalProduct } from "@ai-ec/core";
import { productMaster } from "@ai-ec/db";
import { sql } from "drizzle-orm";

/** Image slots BASE's list endpoint is documented to return at most. */
export const LIST_IMAGE_SLOTS = 5;

/** Between two values of a key, so that text moving from one to the next changes it. */
const SEP = "\u001f";

/**
 * What BASE's list says of a product: title, description, price and the first five photos, as
 * one md5. The database works out the same for what is stored (storedListKey), so a poll reads
 * 32 characters per product instead of its photo addresses: up to 20 each, for every product,
 * every 15 minutes, was most of what the shops made the database send.
 */
export function listKey(item: Pick<ExternalProduct, "title" | "descriptionHtml" | "priceJpy" | "images">): string {
  const parts = [item.title, item.descriptionHtml, String(item.priceJpy), ...item.images.slice(0, LIST_IMAGE_SLOTS)];
  return createHash("md5").update(parts.join(SEP)).digest("hex");
}

/** listKey of the stored product. concat_ws leaves out the photos that are not there. */
export const storedListKey = () =>
  sql<string>`md5(concat_ws(chr(31), ${productMaster.title}, ${productMaster.descriptionJa}, ${productMaster.priceJpy}::text, ${productMaster.images}->>0, ${productMaster.images}->>1, ${productMaster.images}->>2, ${productMaster.images}->>3, ${productMaster.images}->>4))`;
