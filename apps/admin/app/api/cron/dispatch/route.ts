import type { NextRequest } from "next/server";
import { dispatchRoute } from "../../../../lib/cron-dispatch";

// Asked by worker.ts once a minute: which due scheduled routes have work (lib/cron-dispatch.ts).
export async function POST(req: NextRequest): Promise<Response> {
  return dispatchRoute(req);
}
