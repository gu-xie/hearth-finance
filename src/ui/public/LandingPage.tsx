import React, { useMemo, useState } from "react";
import { api, ApiError } from "../../contracts/api";
import { HearthEmblem } from "../shared/HearthEmblem";
import { Icon } from "../shared/Icon";

function readQueryParams(): { authError: string | null; email: string } {
  if (typeof window === "undefined") return { authError: null, email: "" };
  const params = new URLSearchParams(window.location.search);
  return {
    authError: params.get("auth_error"),
    email: params.get("email") ?? "",
  };
}

function describeAuthError(code: string | null, email: string): string | null {
  if (!code) return null;
  if (code === "not_invited") {
    return email
      ? `${email} is not on the private beta allowlist yet. Join the waitlist below and we'll let you in.`
      : "That Google account is not on the private beta allowlist yet. Join the waitlist below.";
  }
  if (code === "email_unverified") {
    return "Your Google account email must be verified before signing in.";
  }
  if (code === "invalid_state") {
    return "Your sign-in session expired. Please try Continue with Google again.";
  }
  if (code === "oauth_unconfigured") {
    return "Google sign-in is not yet configured on this server.";
  }
  return `Sign-in could not be completed (${code}). Please try again.`;
}

export const LandingPage: React.FC<{ onNavigateLegal: (page: "privacy" | "terms") => void }> = ({
  onNavigateLegal,
}) => {
  const initial = useMemo(() => readQueryParams(), []);
  const authBanner = describeAuthError(initial.authError, initial.email);

  const [email, setEmail] = useState(initial.email);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submittedMsg, setSubmittedMsg] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const handleWaitlistSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmittedMsg(null);
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes("@")) {
      setFormError("Please enter a valid email address.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.submitWaitlist({
        email: trimmed,
        name: name.trim() || undefined,
        note: note.trim() || undefined,
      });
      setSubmittedMsg(
        res.already_requested
          ? `${res.email} is already on the waitlist (${res.status}).`
          : `You're on the waitlist! We'll whitelist ${res.email} when your spot opens.`,
      );
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not submit waitlist request.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "var(--bg)",
        color: "var(--text)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <header
        style={{
          maxWidth: 1040,
          width: "100%",
          margin: "0 auto",
          padding: "20px 24px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 16,
        }}
      >
        <div className="brand-lockup" style={{ fontSize: 16 }}>
          <HearthEmblem size={24} />
          <span>Hearth Money</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="badge badge-local">
            <Icon name="shield" size={11} />
            Invite-Only Beta
          </span>
          <a href="/api/v1/auth/google/start" className="btn btn-primary btn-sm">
            Continue with Google
          </a>
        </div>
      </header>

      <main
        style={{
          maxWidth: 1040,
          width: "100%",
          margin: "0 auto",
          padding: "36px 24px 64px",
          flex: 1,
          display: "flex",
          flexDirection: "column",
          gap: 36,
        }}
      >
        {authBanner && (
          <div className="auth-alert" role="alert" data-testid="landing-auth-error">
            {authBanner}
          </div>
        )}

        <section style={{ textAlign: "center", maxWidth: 720, margin: "0 auto" }}>
          <h1 style={{ fontSize: 38, lineHeight: 1.15, letterSpacing: "-0.03em", margin: "0 0 14px" }}>
            Your ledger stays on your machine. Your household stays in sync anywhere.
          </h1>
          <p style={{ fontSize: 16, color: "var(--text-muted)", lineHeight: 1.6, margin: "0 0 24px" }}>
            Hearth Money is a privacy-first personal and household finance app. Keep your encrypted
            SQLCipher vault and bank tokens on your own Mac or Windows computer—and access Spend
            Pulse, keyboard-first triage, and Monarch migrations from any browser through our hosted
            Cloudflare relay over TLS. The Cloudflare relay processes financial data in transit
            until end-to-end encryption ships.
          </p>
          <div style={{ display: "flex", justifyContent: "center", gap: 12, flexWrap: "wrap" }}>
            <a href="/api/v1/auth/google/start" className="btn btn-primary">
              Continue with Google
            </a>
            <a href="#waitlist" className="btn">
              Request Early Access
            </a>
          </div>
        </section>

        <section
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: 16,
          }}
        >
          <div className="card" style={{ padding: 20 }}>
            <h2 className="card-title" style={{ marginBottom: 8 }}>
              Privacy Vault (BYOV)
            </h2>
            <p style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.55, margin: 0 }}>
              Run the lightweight Rust <code>hearth-vault</code> agent on Mac or Windows with
              AES-256 SQLCipher encryption and OS Keychain protection. Zero port-forwarding, and
              zero financial rows stored at rest on our servers.
            </p>
          </div>
          <div className="card" style={{ padding: 20 }}>
            <h2 className="card-title" style={{ marginBottom: 8 }}>
              Spend Pulse, Not Guilt Budgets
            </h2>
            <p style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.55, margin: 0 }}>
              Track pace-adjusted rolling variance (vs last month, 3-month avg, 6-month avg, or last
              year), triage transactions at keyboard speed, and see every outbound request in an
              audit log.
            </p>
          </div>
          <div className="card" style={{ padding: 20 }}>
            <h2 className="card-title" style={{ marginBottom: 8 }}>
              Built for Households
            </h2>
            <p style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.55, margin: 0 }}>
              Invite up to 4 household members with Shared and Private account visibility. Connect
              SimpleFIN Bridge, import CSV/OFX/QFX/QIF, or migrate cleanly from Monarch Money.
            </p>
          </div>
        </section>

        <section
          id="waitlist"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
            gap: 20,
            alignItems: "start",
          }}
        >
          <div className="card" style={{ padding: 24 }}>
            <span className="badge badge-local" style={{ marginBottom: 10 }}>
              Founding Member Beta
            </span>
            <h2 className="card-title" style={{ fontSize: 20, marginBottom: 8 }}>
              Free during beta · 14-day trial
            </h2>
            <p style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6, margin: "0 0 12px" }}>
              Hearth Money is currently invite-only. Every invited household starts with a 14-day
              free trial (no credit card required). If a trial ends without subscribing, your
              ledger stays readable and full JSON/CSV exports remain unlocked forever.
            </p>
            <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>
              Early testers lock in Founding Member pricing when public billing opens.
            </p>
          </div>

          <div className="card" style={{ padding: 24 }}>
            <h2 className="card-title" style={{ marginBottom: 12 }}>
              Request Early Access
            </h2>
            {submittedMsg && (
              <div
                className="card"
                role="status"
                style={{ padding: 10, marginBottom: 12, borderColor: "var(--green)", fontSize: 13 }}
              >
                {submittedMsg}
              </div>
            )}
            {formError && (
              <div className="auth-alert" role="alert" style={{ marginBottom: 12 }}>
                {formError}
              </div>
            )}
            <form
              onSubmit={(e) => void handleWaitlistSubmit(e)}
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="section-label">Google Email</span>
                <input
                  type="email"
                  className="input"
                  placeholder="you@gmail.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="section-label">Name (optional)</span>
                <input
                  type="text"
                  className="input"
                  placeholder="Alex"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="section-label">What are you migrating from? (optional)</span>
                <input
                  type="text"
                  className="input"
                  placeholder="Monarch, Copilot, spreadsheets..."
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={submitting} style={{ marginTop: 4 }}>
                {submitting ? "Submitting..." : "Join Waitlist"}
              </button>
            </form>
          </div>
        </section>
      </main>

      <footer
        style={{
          borderTop: "1px solid var(--border)",
          padding: "18px 24px",
          fontSize: 12,
          color: "var(--text-muted)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          maxWidth: 1040,
          width: "100%",
          margin: "0 auto",
        }}
      >
        <span>© {new Date().getFullYear()} Hearth Money · hearthmoney.app</span>
        <div style={{ display: "flex", gap: 16 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onNavigateLegal("privacy")}
          >
            Privacy Policy
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onNavigateLegal("terms")}
          >
            Terms of Service
          </button>
        </div>
      </footer>
    </div>
  );
};
