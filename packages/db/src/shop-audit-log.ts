import { desc, eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { auditLog } from "./schema.js";

/**
 * The newest records of one shop. Never those without a shop (tenant_id NULL): they are the
 * platform's own, and a password reset carries the email address of whoever asked for it.
 */
export async function listShopAuditLog(db: Database, tenantId: string, limit = 200) {
  return db.select().from(auditLog).where(eq(auditLog.tenantId, tenantId)).orderBy(desc(auditLog.createdAt)).limit(limit);
}
