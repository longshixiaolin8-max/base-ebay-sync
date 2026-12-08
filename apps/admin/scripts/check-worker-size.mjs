// Fails when the Cloudflare Worker bundle would not fit the Workers Free plan.
// Runs `wrangler deploy --dry-run` (no account, no upload) on the OpenNext build and reads
// the compressed size wrangler itself reports. Run after `opennextjs-cloudflare build`.
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Workers Free: 3 MiB after compression (Paid: 10 MiB). Unverified against the official
// limits page from this environment -- see provider-pricing.ts for the same caveat.
const FREE_LIMIT_KIB = 3 * 1024;
const WARN_FRACTION = 0.8;

const outdir = mkdtempSync(join(tmpdir(), "worker-size-"));
const out = execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", outdir], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const m = out.match(/Total Upload: ([\d.]+) KiB \/ gzip: ([\d.]+) KiB/);
if (!m) {
  console.error(out);
  throw new Error("could not read the bundle size from wrangler's output");
}
const gzipKib = Number(m[2]);
const pct = Math.round((gzipKib / FREE_LIMIT_KIB) * 100);
console.log(`Worker bundle: ${m[1]} KiB, ${gzipKib} KiB gzip = ${pct}% of the Workers Free limit (${FREE_LIMIT_KIB} KiB)`);
if (gzipKib > FREE_LIMIT_KIB) {
  console.error("Over the Workers Free limit: this would need Workers Paid (an operator-approved upgrade).");
  process.exit(1);
}
if (gzipKib > FREE_LIMIT_KIB * WARN_FRACTION) console.warn(`::warning::Worker bundle is at ${pct}% of the Workers Free size limit`);
