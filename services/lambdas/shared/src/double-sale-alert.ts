import { DOUBLE_SALE_STEPS } from "@ai-ec/core";
import { getTenantContact, productMaster, syncErrors, type Database } from "@ai-ec/db";
import { and, eq, sql } from "drizzle-orm";
import { sendEmail } from "./email.js";
import { recordSyncError } from "./observability.js";

export interface DoubleSale {
  tenantId: string;
  productId: string;
  /** The channel of the order that arrived after the stock had already reached 0. */
  channel: string;
  externalOrderId: string;
  quantitySold: number;
  occurredAt: Date;
}

const CHANNEL_NAME: Record<string, string> = { base: "BASE", ebay: "eBay" };


export function doubleSaleEmail(input: {
  shopName: string;
  productTitle: string;
  sku: string;
  channel: string;
  externalOrderId: string;
  appUrl: string | null;
}): { subject: string; bodyText: string } {
  const later = CHANNEL_NAME[input.channel] ?? input.channel;
  const lines = [
    `${input.shopName} 様`,
    "",
    "同じ商品が BASE と eBay の両方で売れました。在庫は1つ分しかありません。",
    "",
    `商品: ${input.productTitle}(商品コード ${input.sku})`,
    `後から入った注文: ${later} の注文 ${input.externalOrderId}`,
    "",
    "やること:",
    ...DOUBLE_SALE_STEPS.map((s, i) => `${i + 1}. ${s}`),
  ];
  if (input.appUrl) lines.push("", `管理画面: ${input.appUrl}/sync-errors/`);
  return { subject: "【要対応】同じ商品が BASE と eBay の両方で売れました", bodyText: lines.join("\n") };
}

/**
 * Records a sale that arrived after the product's stock had already reached 0 and emails the
 * shop, once per order: a redelivered sale (the queue delivers at least once) finds the earlier
 * record and does nothing. The email is best effort -- a failed send never fails the sale, and
 * the shop's 「在庫のアラート」 setting turns it off.
 */
export async function alertDoubleSale(db: Database, sale: DoubleSale): Promise<{ recorded: boolean; emailed: boolean }> {
  const [existing] = await db
    .select({ id: syncErrors.id })
    .from(syncErrors)
    .where(
      and(
        eq(syncErrors.tenantId, sale.tenantId),
        eq(syncErrors.errorCode, "possible_double_sale"),
        eq(syncErrors.channel, sale.channel),
        sql`${syncErrors.payload}->>'externalOrderId' = ${sale.externalOrderId}`,
      ),
    )
    .limit(1);
  if (existing) return { recorded: false, emailed: false };

  await recordSyncError(db, {
    tenantId: sale.tenantId,
    channel: sale.channel,
    productId: sale.productId,
    errorCode: "possible_double_sale",
    errorMessage: `${sale.channel} order ${sale.externalOrderId} arrived after this product's stock had already reached zero`,
    payload: { externalOrderId: sale.externalOrderId, quantitySold: sale.quantitySold, occurredAt: sale.occurredAt },
  });

  try {
    const contact = await getTenantContact(db, sale.tenantId);
    if (!contact?.contactEmail || !contact.notificationPreferences.inventoryDiffAlert) return { recorded: true, emailed: false };
    const [product] = await db
      .select({ title: productMaster.title, sku: productMaster.sku })
      .from(productMaster)
      .where(and(eq(productMaster.tenantId, sale.tenantId), eq(productMaster.id, sale.productId)))
      .limit(1);
    const appUrl = process.env.ADMIN_APP_URL?.trim().replace(/\/+$/, "") || null;
    const { subject, bodyText } = doubleSaleEmail({
      shopName: contact.name,
      productTitle: product?.title ?? "(商品名なし)",
      sku: product?.sku ?? "-",
      channel: sale.channel,
      externalOrderId: sale.externalOrderId,
      appUrl,
    });
    await sendEmail({ to: contact.contactEmail, subject, bodyText });
    return { recorded: true, emailed: true };
  } catch (err) {
    console.error("double-sale alert email failed:", (err as Error).message);
    return { recorded: true, emailed: false };
  }
}
