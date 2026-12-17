import type { EmailSender, Env } from "./types";

/**
 * Phase 1 zero-email sender: leaves invite delivery to one-click copyable
 * invite messages returned by the API when `RESEND_API_KEY` is not set.
 */
export const noopEmailSender: EmailSender = {
  async sendPlatformInvite() {
    // Intentionally no-op when Resend is not configured.
  },
  async sendHouseholdInvite() {
    // Intentionally no-op when Resend is not configured.
  },
};

export function buildPlatformInviteMessage(publicUrl: string, email: string): string {
  const url = publicUrl.replace(/\/+$/, "");
  return `You're invited to Hearth Money! Sign in with Google (${email}) at ${url}`;
}

export function buildHouseholdInviteMessage(
  publicUrl: string,
  householdName: string,
  inviterName: string,
  email: string,
): string {
  const url = publicUrl.replace(/\/+$/, "");
  return `${inviterName} invited you to join "${householdName}" on Hearth Money. Sign in with Google (${email}) at ${url}`;
}

export type EmailFetch = (input: string, init: RequestInit) => Promise<Response>;

export function createResendEmailSender(
  apiKey: string,
  fromAddress = "Hearth Money <invites@hearthmoney.app>",
  fetchFn: EmailFetch = fetch,
): EmailSender {
  async function send(to: string, subject: string, text: string): Promise<void> {
    const resp = await fetchFn("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromAddress,
        to: [to],
        subject,
        text,
      }),
    });
    if (!resp.ok) {
      throw new Error(`Resend API error (HTTP ${resp.status})`);
    }
  }

  return {
    async sendPlatformInvite({ to, publicUrl, trialDays, comped }) {
      const planLine = comped
        ? "Your household has been granted complimentary lifetime access."
        : `Your household includes a ${trialDays}-day free trial with no credit card required.`;
      const text = `${buildPlatformInviteMessage(publicUrl, to)}\n\n${planLine}`;
      await send(to, "You're invited to Hearth Money", text);
    },
    async sendHouseholdInvite({ to, publicUrl, householdName, inviterName }) {
      const text = buildHouseholdInviteMessage(publicUrl, householdName, inviterName, to);
      await send(to, `${inviterName} invited you to ${householdName} on Hearth Money`, text);
    },
  };
}

export function resolveEmailSender(env?: Env): EmailSender {
  const apiKey = env?.RESEND_API_KEY?.trim();
  if (!apiKey) return noopEmailSender;
  const from = env?.EMAIL_FROM?.trim() || "Hearth Money <invites@hearthmoney.app>";
  return createResendEmailSender(apiKey, from);
}
