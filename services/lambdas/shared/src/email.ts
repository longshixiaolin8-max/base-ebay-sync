import { Resend } from "resend";

export interface SendEmailInput {
  to: string;
  subject: string;
  bodyText: string;
}

let client: Resend | undefined;

function getClient(): Resend {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured -- see docs/vercel-cron-setup.md before this can send anything");
  }
  client ??= new Resend(apiKey);
  return client;
}

/** Whether this deployment can send mail at all; without it a notice is only shown on the screens. */
export function isEmailReady(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM_ADDRESS);
}

/**
 * Sends a plain-text transactional email via Resend, replacing SES as part of the move off
 * AWS. EMAIL_FROM_ADDRESS must be a domain verified in the Resend dashboard (same "the
 * platform provisions the capability, a human verifies the real sending identity"
 * relationship SES_FROM_EMAIL had before) -- until then this throws a clear, specific error
 * rather than silently no-op'ing.
 *
 * Resend's own SDK never rejects on an API-level failure (invalid recipient, unverified
 * domain, quota exceeded, ...) -- it resolves with `{ data: null, error }` instead. Every
 * existing call site (admin-api/signup/stripe-webhook) already treats a failed send as
 * best-effort by catching this function's *rejection*, so that error is turned into a thrown
 * Error here to keep that same contract rather than silently returning success-shaped data.
 *
 * Deliberately no retry/queue here, same as before: a transient Resend error just means one
 * notification email is missed, never a stuck job.
 */
export async function sendEmail(input: SendEmailInput): Promise<void> {
  const fromEmail = process.env.EMAIL_FROM_ADDRESS;
  if (!fromEmail) {
    throw new Error("EMAIL_FROM_ADDRESS is not configured -- see docs/vercel-cron-setup.md before this can send anything");
  }
  const { error } = await getClient().emails.send({
    from: fromEmail,
    to: input.to,
    subject: input.subject,
    text: input.bodyText,
  });
  if (error) {
    throw new Error(`Resend email send failed: ${error.message}`);
  }
}
