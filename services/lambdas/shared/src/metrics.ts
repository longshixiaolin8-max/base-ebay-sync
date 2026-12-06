/**
 * Item #3 of the user's follow-up ask ("直接通知が来る仕組みがない"): nothing previously
 * surfaced a repeated sync failure or channel isolation to the user directly -- both were
 * only visible by opening the admin dashboard. `recordSyncError` already catches every sync
 * failure, and every poller already computes `isChannelIsolated`, so both hook into one
 * structured log line each.
 *
 * Simplified off AWS CloudWatch's Embedded Metric Format (the old `_aws.CloudWatchMetrics`
 * envelope, which only CloudWatch Logs' own ingestion understood) as part of the move to
 * Vercel: no equivalent log-to-metric pipeline exists there, so that envelope was dead
 * weight -- a plain structured JSON line is exactly as greppable/queryable in Vercel's own
 * log search, and costs nothing extra to emit. A real alerting pipeline on top of this
 * (the old MonitoringStack's alarm+email) is intentionally not rebuilt here -- out of this
 * phase's scope; these calls remain the hook point for a future one.
 */
function emitMetric(event: string, dimensions: Record<string, string>): void {
  console.log(JSON.stringify({ event, ...dimensions }));
}

/** Channel+ErrorCode together on one line -- enough for Vercel's log search to filter on
 *  either "does this channel have a failure problem right now" or "which error is recurring". */
export function emitSyncErrorMetric(channel: string | null | undefined, errorCode: string): void {
  emitMetric("sync_error", { channel: channel ?? "unknown", errorCode });
}

export function emitChannelIsolatedMetric(channel: string): void {
  emitMetric("channel_isolated", { channel });
}

/** Fixed-size, low-cardinality event taxonomy for security anomaly monitoring.
 * Never place IPs, emails, JWTs, request data or tokens in these dimensions.
 * Deterministic detectors remain authoritative: AI can only summarize alerts. */
export type SecurityDenialType =
  | "ebay_signature_invalid"
  | "ebay_destination_invalid"
  | "stripe_signature_invalid"
  | "operator_access_denied"
  | "tenant_claim_missing"
  | "cloudfront_origin_denied";

export function emitSecurityDenialMetric(kind: SecurityDenialType): void {
  emitMetric("security_denial", { eventType: kind });
}
