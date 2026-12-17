import type { EmailSender } from "./types";

/**
 * Phase 1 zero-email sender: logs no secrets and leaves invite delivery to
 * one-click copyable invite messages returned by the API. Replaced by Resend
 * in Phase 2 (PR 8) without changing route business logic.
 */
export const noopEmailSender: EmailSender = {
  async sendPlatformInvite() {
    // Intentionally no-op in Phase 1.
  },
  async sendHouseholdInvite() {
    // Intentionally no-op in Phase 1.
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
