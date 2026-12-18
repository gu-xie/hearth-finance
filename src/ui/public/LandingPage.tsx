import React, { useMemo, useState } from "react";
import { api, ApiError } from "../../contracts/api";
import { HearthEmblem } from "../shared/HearthEmblem";
import { Icon } from "../shared/Icon";

import { NetWorthChart, type NetWorthTimeframe } from "../shared/NetWorthChart";
import { formatCents } from "../shared/MoneyCell";

const sample = [98420, 102300, 101600, 108900, 110500, 108200, 114600, 116700, 115400, 121900, 123100, 128640]
  .map((amount, i) => ({
    date: `2025-${String(i + 1).padStart(2, "0")}-01`,
    net_worth_cents: amount * 100,
    assets_cents: (amount + 12400) * 100,
    liabilities_cents: 1240000,
  }));

function PortfolioPreview() {
  const [range, setRange] = useState<NetWorthTimeframe>("1Y");
  const last = sample[sample.length - 1];
  return (
    <section className="portfolio" data-theme="dark" aria-label="Sample household">
      <div className="portfolio-row">
        <span>Household net worth</span>
        <div className="segmented" role="group" aria-label="Sample chart period">
          {(["3M", "6M", "1Y"] as const).map(period => (
            <button key={period} aria-pressed={range === period}
              className={`segmented-btn ${range === period ? "active" : ""}`}
              onClick={() => setRange(period)}>{period}</button>
          ))}
        </div>
      </div>
      <strong className="hero-figure">{formatCents(last.net_worth_cents)}</strong>
      <NetWorthChart points={sample} timeframe={range} height={210} />
      <div className="portfolio-row">
        <span>Assets <b>{formatCents(last.assets_cents)}</b></span>
        <span>Liabilities <b>{formatCents(last.liabilities_cents)}</b></span>
        <small>Sample data</small>
      </div>
    </section>
  );
}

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
    <div className="landing" data-theme="light">
      <header>
        <div className="brand-lockup"><HearthEmblem size={34} /> Hearth Money</div>
        <a className="btn" href="/api/v1/auth/google/start">Continue with Google</a>
      </header>
      <main>
        {authBanner && (
          <div className="auth-alert" role="alert" data-testid="landing-auth-error">{authBanner}</div>
        )}
        <div className="landscape">
          <div className="landing-hero">
            <div>
              <span className="beta-label">Invite-only beta</span>
              <h1>Money feels<br />better <em>at home.</em></h1>
              <p>See what you own, what you owe, and where your money goes. Share a view with your household while your encrypted ledger stays on your computer.</p>
              <a href="#waitlist" className="btn btn-primary">Request early access <span aria-hidden="true">↗</span></a>
            </div>
            <PortfolioPreview />
          </div>
        </div>
        <section className="benefits" aria-label="Features">
          <article>
            <Icon name="shield" size={26} />
            <h2>Keep your ledger close</h2>
            <p>Store your encrypted records on your Mac or PC. Browser access uses TLS. Our Cloudflare relay processes financial data in transit until end-to-end encryption ships. We store no financial rows at rest on our servers.</p>
          </article>
          <article>
            <Icon name="pulse" size={26} />
            <h2>Spot spending shifts</h2>
            <p>Spend Pulse compares this month’s pace with past months. Open a category to see which purchases made the difference.</p>
          </article>
          <article>
            <Icon name="accounts" size={26} />
            <h2>Choose what to share</h2>
            <p>Invite up to four household members. Keep individual accounts private and track shared expenses together.</p>
          </article>
        </section>
        <section id="waitlist">
          <div>
            <span className="beta-label">Founding member beta</span>
            <h2>Bring your history with you.</h2>
            <p>Connect through SimpleFIN, move from Monarch Money, or import CSV, OFX, QFX, and QIF files.</p>
            <p>Invited households get a 14-day trial without a credit card. You can always read your ledger and export JSON or CSV after the trial.</p>
            <p>Early testers lock in founding member pricing when public billing opens.</p>
          </div>
          <div className="card">
            <h2 className="card-title">Request early access</h2>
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

      <footer>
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
