// Puts a copy saved from the operator screen (控えを保存する) into an EMPTY database that has
// the tables already (every file of packages/db/migrations applied). All or nothing.
// Run: pnpm --filter @ai-ec/db build && DATABASE_URL=postgres://… node scripts/restore-backup.mjs <file>
// Not in the copy: photos in the storage, and the logins (Supabase Auth). In a new Supabase
// project each shop's tenants.auth_user_id must be pointed at its new login.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createDbClient, restoreBackup } from "../packages/db/dist/index.js";

const file = process.argv[2];
if (!file || !process.env.DATABASE_URL) {
  console.error("usage: DATABASE_URL=postgres://… node scripts/restore-backup.mjs <file>");
  process.exit(2);
}
const bytes = readFileSync(file);
const text = (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString("utf8");
const db = createDbClient({ connectionString: process.env.DATABASE_URL });
try {
  const { savedAt, restored, leftOut } = await restoreBackup(db, text);
  console.log(`saved at ${savedAt}`);
  console.table(restored);
  if (Object.keys(leftOut).length > 0) console.log("left out (what they belonged to was already deleted):", leftOut);
} catch (err) {
  console.error(`nothing was changed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
