import { loginRefused } from "@ai-ec/core";
import { and, eq, gte } from "drizzle-orm";
import type { Database } from "./client.js";
import { shouldThrottleChannel } from "./rate-control.js";
import { oauthConnections, syncErrors } from "./schema.js";

export interface ChannelIsolationDecision {
  channel: string;
  isolated: boolean;
  reasons: string[];
  windowMinutes: number;
}

const DEFAULT_WINDOW_MINUTES = 15;
/** An OAuth failure needs a human to re-authenticate -- unlike a transient 429/5xx it will
 *  never self-heal by retrying, so even a single occurrence is enough to isolate the
 *  channel rather than waiting for a pattern to emerge (see getValidAccessToken). */
const AUTH_FAILURE_PATTERN = /access token.*expired|no refresh token is stored|no oauth connection stored/i;

/** How the reason of a broken login begins. The screens look for these words. */
export const AUTH_FAILURE_REASON = "an authentication failure was recorded";

/** Two runs can renew one login at the same moment: the later one, or a run still using the key
 *  from before, is refused although the login is good. */
const JUST_RENEWED_MS = 2 * 60_000;

/**
 * Connecting again (or a token refresh that worked) proves the login good: failures from before
 * it say nothing any more, and must not hold the shop's stock back for the rest of the window.
 */
async function failedSinceLastLogin(db: Database, tenantId: string, channel: string, failures: { createdAt: Date }[]): Promise<boolean> {
  const connections = await db
    .select({ updatedAt: oauthConnections.updatedAt })
    .from(oauthConnections)
    .where(and(eq(oauthConnections.tenantId, tenantId), eq(oauthConnections.channel, channel)));
  const lastLogin = Math.max(0, ...connections.map((c) => c.updatedAt.getTime()));
  return failures.some((f) => f.createdAt.getTime() > lastLogin + JUST_RENEWED_MS);
}

/**
 * Item A of the third hardening round ("チャネル障害時の隔離モード -- eBay障害中は
 * eBayだけ自動隔離し、BASEは正常運用を継続"). A channel is isolated -- every scheduled
 * poll and every publish/update attempt for it skipped -- when either:
 *
 *  - a real authentication failure was recorded for it (expired token with no refresh
 *    token, no OAuth connection at all, or a login the site refuses: see loginRefused) that
 *    no later run has got past, or
 *  - it looks rate-limited/unhealthy by the same real 429/5xx signal shouldThrottleChannel
 *    already uses (item #4 of the second hardening round).
 *
 * Deliberately stateless like that function -- no persisted "isolated" flag to remember to
 * clear. Once the underlying problem is actually fixed, the next probe (the failure ageing
 * out of the window) succeeds and isolation lifts on its own; until then this channel is
 * left alone and every *other* channel keeps operating exactly as if nothing were wrong.
 */
export async function isChannelIsolated(
  db: Database,
  tenantId: string,
  channel: string,
  windowMinutes = DEFAULT_WINDOW_MINUTES,
): Promise<ChannelIsolationDecision> {
  const since = new Date(Date.now() - windowMinutes * 60 * 1000);
  const reasons: string[] = [];

  const recentErrors = await db
    .select()
    .from(syncErrors)
    .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.channel, channel), gte(syncErrors.createdAt, since)));
  const authFailures = recentErrors.filter((e) => !e.resolved && (AUTH_FAILURE_PATTERN.test(e.errorMessage) || loginRefused(e.errorMessage)));
  if (authFailures.length > 0 && (await failedSinceLastLogin(db, tenantId, channel, authFailures))) {
    reasons.push(
      `${AUTH_FAILURE_REASON} for ${channel} in the last ${windowMinutes}min -- this needs a ` +
        `human to re-authenticate, it will not resolve itself by retrying`,
    );
  }

  const throttle = await shouldThrottleChannel(db, tenantId, channel, windowMinutes);
  reasons.push(...throttle.reasons);

  return { channel, isolated: reasons.length > 0, reasons, windowMinutes };
}
