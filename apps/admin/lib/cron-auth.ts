import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Gate for every route that used to be an EventBridge-scheduled or SQS-triggered Lambda --
 * now invoked over plain HTTP (Supabase pg_cron via pg_net, or Vercel Cron), so it needs its
 * own authenticity check in place of "only EventBridge/SQS could ever invoke this ARN".
 * Same shared-secret-header shape as requireCloudFrontOrigin/verifyWebhookDestinationToken
 * elsewhere in this codebase: compares `Authorization: Bearer <CRON_SECRET>` with
 * timingSafeEqual. Deliberately fails closed (unlike requireCloudFrontOrigin's no-op when
 * unconfigured) -- these routes can claim real jobs and mutate tenant data, so a CRON_SECRET
 * that's merely forgotten must never silently leave the route wide open.
 */
export function requireCronSecret(req: NextRequest): NextResponse | null {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    return NextResponse.json({ error: "cron_secret_not_configured" }, { status: 500 });
  }

  const provided = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!provided) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return null;
}
