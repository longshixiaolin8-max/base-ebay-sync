import { NextResponse, type NextRequest } from "next/server";
import { requireCronSecret } from "./cron-auth";

/**
 * Shared shell for every route that replaces an EventBridge-scheduled or job-draining
 * Lambda (no APIGatewayProxyEventV2 to adapt -- these handlers always took no arguments).
 * Gates on CRON_SECRET, then runs the handler and reports its own result/thrown error as
 * JSON, so a failure here surfaces to whatever's polling (Supabase pg_cron's own job log,
 * or a manual curl) instead of disappearing into a 500 with no body.
 */
export async function invokeJobRoute(req: NextRequest, run: () => Promise<unknown>): Promise<NextResponse> {
  const denied = requireCronSecret(req);
  if (denied) return denied;

  try {
    const result = await run();
    return NextResponse.json({ ok: true, result: result ?? null });
  } catch (err) {
    console.error("job route failed:", (err as Error).message);
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
