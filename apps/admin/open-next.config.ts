// Cloudflare Workers build (OpenNext). No incremental cache: the app has no ISR, no
// next/image and no middleware, and R2 would need a payment method on the account even
// at its free tier. Every page is either static (served from Workers Static Assets) or a
// Route Handler that runs per request.
import { defineCloudflareConfig } from "@opennextjs/cloudflare";

export default defineCloudflareConfig({});
