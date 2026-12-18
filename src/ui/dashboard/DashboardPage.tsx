import React, { useEffect, useState } from "react";
import { api, ApiError } from "../../contracts/api";
import type {
  Account,
  AiStatus,
  CashFlowReport,
  Connection,
  InsightsAnswer,
  NetWorthPoint,
  RecurringSeries,
} from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { formatYearMonth, getCurrentYearMonth } from "../../utils/date";
import { Icon } from "../shared/Icon";
import { MoneyCell } from "../shared/MoneyCell";
import { NetWorthChart, type NetWorthTimeframe } from "../shared/NetWorthChart";
import { PrivacyBadge } from "../shared/PrivacyBadge";
import { SankeyChart } from "../shared/SankeyChart";
import { VariancePill } from "../shared/VariancePill";

type VaultConnectionState = "ready" | "not_paired" | "offline";

export const DashboardPage: React.FC = () => {
  const {
    refreshTick,
    triggerRefresh,
    setRoute,
    simulateSync,
    unreviewedCount,
    pushToast,
    currentUser,
    edition,
    demoMode,
    sandboxBusy,
    loadSampleData,
    navigateToTransactions,
    openManualAccountModal,
    openConnectionModal,
    vaultConnectionPhase,
    connectingVaultName,
    beginVaultConnectionWatch,
  } = useApp();

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [netWorth, setNetWorth] = useState<NetWorthPoint[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [cashFlow, setCashFlow] = useState<CashFlowReport | null>(null);
  const [recurring, setRecurring] = useState<RecurringSeries[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [vaultState, setVaultState] = useState<VaultConnectionState>("ready");
  const [vaultMessage, setVaultMessage] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [timeframe, setTimeframe] = useState<NetWorthTimeframe>("1Y");
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<InsightsAnswer | null>(null);
  const currentMonth = getCurrentYearMonth();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [accts, nw, conns, cf, rec, ai] = await Promise.all([
          api.getAccounts(),
          api.getNetWorth(12),
          api.getConnections(),
          api.getCashFlow(currentMonth),
          api.getRecurring(),
          api.getAiStatus(),
        ]);
        if (cancelled) return;
        setAccounts(accts);
        setNetWorth(nw);
        setConnections(conns);
        setCashFlow(cf);
        setRecurring(rec);
        setAiStatus(ai);
        setVaultState("ready");
        setVaultMessage(null);
        setLoaded(true);
      } catch (err) {
        if (!cancelled) {
          if (err instanceof ApiError && err.code === "vault_not_paired") {
            setVaultState("not_paired");
            setVaultMessage(err.message);
            setLoaded(true);
            return;
          }
          if (err instanceof ApiError && (err.code === "vault_offline" || err.code === "vault_timeout")) {
            setVaultState("offline");
            setVaultMessage(err.message);
            setLoaded(true);
            return;
          }
          setLoaded(true);
          pushToast(err instanceof Error ? err.message : "Failed to load dashboard data");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, currentMonth, pushToast]);

  const latestNw = netWorth[netWorth.length - 1];
  const prevNw = netWorth[Math.max(0, netWorth.length - 2)];
  const nwDelta = latestNw && prevNw ? latestNw.net_worth_cents - prevNw.net_worth_cents : 0;

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    try {
      const res = await api.askHearth(question.trim());
      setAnswer(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to query Hearth");
    } finally {
      setAsking(false);
    }
  };

  const handleSankeySelect = (label: string, kind: "income" | "expense" | "savings") => {
    if (kind === "savings") return;
    const query = label.includes(" ") ? `category:"${label}"` : `category:${label}`;
    navigateToTransactions(query, "all");
  };

  const isVaultConnecting = !demoMode && vaultConnectionPhase === "connecting" && vaultState !== "ready";
  const isVaultUnavailable = loaded && !demoMode && vaultState !== "ready";
  const isEmptyVault = loaded && vaultState === "ready" && accounts.length === 0;
  const canSeedSample = demoMode || currentUser?.role === "admin";

  const needsAttention = connections.some(connection => connection.status !== "healthy");
  const connectionHealth = (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">Connection Health</h2>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void simulateSync()}
          disabled={connections.length === 0}
        >
          <Icon name="refresh" size={12} /> Sync All
        </button>
      </div>

      {connections.length === 0 ? (
        <div className="empty-state" style={{ padding: "20px 14px" }}>
          <div className="empty-state-icon">
            <Icon name="accounts" size={16} />
          </div>
          <div className="empty-state-title">No read-only bank feeds yet</div>
          <div className="empty-state-desc">
            Connect SimpleFIN, Teller, or Plaid to sync balances automatically.
          </div>
          <div className="empty-state-actions">
            <button type="button" className="btn btn-sm btn-primary" onClick={openConnectionModal}>
              <Icon name="plus" size={12} /> Add Connection
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {connections.map((c) => (
            <div
              key={c.id} className="dashboard-row"
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 500, fontSize: 12 }}>
                  <span className={`status-dot ${c.status}`} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {c.display_name}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                  {c.status === "healthy"
                    ? `Synced ${c.last_sync_at?.slice(11, 16) ?? "recently"} UTC`
                    : c.last_error ?? c.status}
                </div>
              </div>
              {c.status === "needs_reauth" ? (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void simulateSync()}
                >
                  Reconnect
                </button>
              ) : (
                <span className="badge badge-local" style={{ fontSize: 10 }}>
                  Healthy
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const upcomingBills = (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">Upcoming Bills &amp; Alerts</h2>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRoute("recurring")}>
          All ({recurring.length})
        </button>
      </div>

      {recurring.length === 0 ? (
        <div className="empty-state" style={{ padding: "20px 14px" }}>
          <div className="empty-state-icon">
            <Icon name="recurring" size={16} />
          </div>
          <div className="empty-state-title">No recurring bills detected</div>
          <div className="empty-state-desc">
            Once multi-month history is present, Hearth automatically tracks due dates and price hikes.
          </div>
          <div className="empty-state-actions">
            <button type="button" className="btn btn-sm" onClick={() => setRoute("recurring")}>
              View Recurring
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {recurring.slice(0, 5).map((r) => (
            <div
              key={r.id} className="dashboard-row"
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 500, fontSize: 12 }}>{r.merchant_name}</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }} className="tabular-nums">
                  Due {r.next_expected_date} · {r.cadence}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {r.status === "price_hike" && r.price_change_pct != null && (
                  <VariancePill variancePct={r.price_change_pct} forceSpike />
                )}
                <MoneyCell cents={r.last_amount_cents} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const panels = (
    <div className="dashboard-panels">
      <div className="grid-main-aside">
        <div className="card portfolio" data-theme="dark">
          <div className="card-header" style={{ alignItems: "flex-start" }}>
            <div>
              <div className="section-label">Household Net Worth</div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 4, flexWrap: "wrap" }}>
                <span className="hero-figure">
                  <MoneyCell cents={latestNw?.net_worth_cents ?? 0} />
                </span>
                {netWorth.length >= 2 && (
                  <span
                    className={`badge tabular-nums ${nwDelta >= 0 ? "badge-local" : "variance-spike"}`}
                  >
                    <MoneyCell cents={nwDelta} showSign /> MoM
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", justifyContent: "flex-end" }}>
              <div style={{ display: "flex", gap: 16, textAlign: "right" }}>
                <div>
                  <div className="section-label">Assets</div>
                  <div style={{ fontWeight: 600, marginTop: 2 }}>
                    <MoneyCell cents={latestNw?.assets_cents ?? 0} />
                  </div>
                </div>
                <div>
                  <div className="section-label">Liabilities</div>
                  <div style={{ fontWeight: 600, marginTop: 2 }}>
                    <MoneyCell cents={-(latestNw?.liabilities_cents ?? 0)} />
                  </div>
                </div>
              </div>

              <div className="segmented" role="group" aria-label="Net worth timeframe">
                {(["3M", "6M", "1Y"] as NetWorthTimeframe[]).map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    className={`segmented-btn ${timeframe === tf ? "active" : ""}`}
                    aria-pressed={timeframe === tf}
                    onClick={() => setTimeframe(tf)}
                    style={{ padding: "3px 8px", fontSize: 11 }}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <NetWorthChart points={netWorth} timeframe={timeframe} height={210} />

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              marginTop: 10,
              fontSize: 12,
              color: "var(--text-muted)",
            }}
          >
            <span>
              {accounts.length} visible {accounts.length === 1 ? "account" : "accounts"} (
              {accounts.filter((a) => a.visibility === "private").length} private)
            </span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setRoute("transactions")}
            >
              {unreviewedCount} items in Triage Inbox →
            </button>
          </div>
        </div>

        {needsAttention ? connectionHealth : upcomingBills}
      </div>

      <div className="grid-main-aside">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Cash Flow — {formatYearMonth(cashFlow?.month ?? currentMonth, "long")}</h2>
              <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                Transfers excluded · Click any flow to drill down · Savings rate{" "}
                <strong className="tabular-nums" style={{ color: "var(--green)" }}>
                  {cashFlow?.savings_rate_pct ?? 0}%
                </strong>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setRoute("spend-pulse")}>
              Open Spend Pulse →
            </button>
          </div>
          {!isEmptyVault && cashFlow && (
            <dl className="cash-summary">
              <div><dt>Income</dt><dd><MoneyCell cents={cashFlow.income_cents} /></dd></div>
              <div><dt>Spending</dt><dd><MoneyCell cents={cashFlow.expenses_cents} /></dd></div>
              <div><dt>Net savings</dt><dd><MoneyCell cents={cashFlow.net_savings_cents} colorize /></dd></div>
            </dl>
          )}
          {cashFlow && <SankeyChart report={cashFlow} onSelectGroup={handleSankeySelect} />}
        </div>

        {needsAttention ? upcomingBills : connectionHealth}
      </div>
      {/* Inline Ask Hearth AI Bar */}
      <div className="card card-compact">
        <form onSubmit={handleAsk} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Icon name="sparkles" size={15} />
          <input
            type="text"
            className="input"
            style={{ flex: 1, minWidth: "min(220px, 100%)" }}
            placeholder='Ask Hearth: How much did we spend on dining this month?'
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <PrivacyBadge
            scope={aiStatus?.insights_profile.privacy_scope ?? "on_this_host"}
            host={aiStatus?.insights_profile.host}
          />
          <button type="submit" className="btn btn-primary" disabled={asking}>
            {asking ? "Querying..." : "Ask Hearth"}
          </button>
        </form>

        {answer && (
          <div
            style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: "var(--radius-md)",
              background: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
              <span style={{ fontWeight: 500 }}>{answer.answer}</span>
              <span className="mono tabular-nums" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                {answer.provider_id} · {answer.latency_ms}ms
              </span>
            </div>
            {answer.citations.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                {answer.citations.map((cit) => (
                  <span
                    key={cit.transaction_id}
                    className="badge chip-shared tabular-nums"
                    style={{ fontSize: 11 }}
                  >
                    {cit.posted_date.slice(5)} · {cit.merchant_name} (<MoneyCell cents={cit.amount_cents} />)
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="dashboard">
      {/* SaaS Vault Provisioning / Connecting / Reconnect Onboarding */}
      {isVaultUnavailable && (
        <section
          className="onboarding-hero"
          aria-label={
            isVaultConnecting
              ? "Connecting to your Privacy Vault"
              : vaultState === "not_paired"
                ? "Set up your Privacy Vault"
                : "Reconnect your Privacy Vault"
          }
          data-testid="vault-onboarding-card"
        >
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <span className={`badge ${isVaultConnecting ? "badge-local" : ""}`} style={{ marginBottom: 8 }}>
                {isVaultConnecting ? (
                  <span className="vault-pulse-dot" aria-hidden="true" />
                ) : (
                  <Icon name="shield" size={11} />
                )}
                {isVaultConnecting
                  ? "Establishing secure tunnel…"
                  : vaultState === "not_paired"
                    ? "Step 2 of 4 · Provision Privacy Vault"
                    : "Privacy Vault offline"}
              </span>
              <h2 className="card-title" style={{ fontSize: 18, marginTop: 4 }}>
                {isVaultConnecting
                  ? `Connecting to ${connectingVaultName ?? "your Privacy Vault"}…`
                  : vaultState === "not_paired"
                    ? "Provision your Privacy Vault to get started"
                    : "Your Privacy Vault is currently offline"}
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-secondary)", maxWidth: 640, lineHeight: 1.55 }}>
                {isVaultConnecting
                  ? "Pairing is confirmed. Waiting for Hearth Vault on your computer to finish connecting — your dashboard will load automatically."
                  : vaultState === "not_paired"
                    ? "Hearth Money keeps your encrypted SQLCipher ledger on your own Mac or Windows computer. Install and pair Hearth Vault first, then connect banks or import your history."
                    : (vaultMessage ?? "Start Hearth Vault on your computer to reconnect your encrypted ledger.")}
              </p>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {!isVaultConnecting && vaultState === "offline" && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    beginVaultConnectionWatch();
                    triggerRefresh();
                  }}
                >
                  <Icon name="refresh" size={12} /> Retry Connection
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setRoute("vault")}
              >
                {isVaultConnecting
                  ? "View Vault Status →"
                  : vaultState === "not_paired"
                    ? "Set up Privacy Vault →"
                    : "Open Vault Setup →"}
              </button>
            </div>
          </div>

          <ol className="setup-checklist">
            <li className="setup-checklist-item done">
              <div className="setup-checklist-head">
                <span className="vault-step-badge"><Icon name="check" size={11} /></span>
                <span>Sign in</span>
              </div>
              <p className="setup-checklist-desc">
                Signed in as {currentUser?.display_name ?? "household member"}.
              </p>
            </li>

            <li className="setup-checklist-item active">
              <div className="setup-checklist-head">
                <span className="vault-step-badge">2</span>
                <span>{vaultState === "not_paired" ? "Provision Vault" : "Start Vault"}</span>
              </div>
              <p className="setup-checklist-desc">
                {vaultState === "not_paired"
                  ? "Download Hearth Vault on macOS or Windows and confirm your 8-character pairing code."
                  : "Open Hearth Vault from your macOS menu bar or run hearth-vault run on Windows."}
              </p>
            </li>

            <li className="setup-checklist-item">
              <div className="setup-checklist-head">
                <span className="vault-step-badge">3</span>
                <span>Add accounts</span>
              </div>
              <p className="setup-checklist-desc">
                Connect SimpleFIN, Teller, or Plaid, import Monarch/CSV, or load sample data.
              </p>
            </li>

            <li className="setup-checklist-item">
              <div className="setup-checklist-head">
                <span className="vault-step-badge">4</span>
                <span>Review overview</span>
              </div>
              <p className="setup-checklist-desc">
                Track net worth, cash flow, upcoming bills, and shared household spending.
              </p>
            </li>
          </ol>
        </section>
      )}

      {/* Empty Vault Onboarding Hero (P0-5) */}
      {isEmptyVault && (
        <section className="onboarding-hero" aria-label="Welcome to Hearth Money">
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <span className="badge badge-local" style={{ marginBottom: 8 }}>
                <Icon name="shield" size={11} />{" "}
                {edition === "saas" && !demoMode
                  ? "Step 3 of 4 · Privacy Vault online"
                  : "Encrypted vault ready"}
              </span>
              <h2 className="card-title" style={{ fontSize: 18, marginTop: 4 }}>
                Welcome to Hearth Money — Get Started
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-secondary)", maxWidth: 640 }}>
                Connect a bank, add an account by hand, or bring in your transaction history.
              </p>
            </div>
          </div>

          <div className="onboarding-grid">
            {canSeedSample && (
              <button
                type="button"
                className="onboarding-tile featured"
                onClick={() => void loadSampleData()}
                disabled={sandboxBusy}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                  <span className="empty-state-icon" style={{ background: "var(--green-soft)", color: "var(--green)" }}>
                    <Icon name="database" size={16} />
                  </span>
                </div>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text-primary)" }}>
                    {sandboxBusy ? "Seeding Sample Data..." : "Load 12-Month Sample Data"}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>
                    Reversible sandbox dataset · never touches real accounts
                  </div>
                </div>
              </button>
            )}

            <button type="button" className="onboarding-tile" onClick={openConnectionModal}>
              <span className="empty-state-icon">
                <Icon name="refresh" size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text-primary)" }}>
                  Connect Read-Only Bank
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>
                  SimpleFIN Bridge, Teller BYO mTLS, or Plaid BYO
                </div>
              </div>
            </button>

            <button type="button" className="onboarding-tile" onClick={openManualAccountModal}>
              <span className="empty-state-icon">
                <Icon name="plus" size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text-primary)" }}>
                  Add Manual Account
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>
                  Track checking, brokerage, real estate, cash, or loans
                </div>
              </div>
            </button>

            <button type="button" className="onboarding-tile" onClick={() => setRoute("import")}>
              <span className="empty-state-icon">
                <Icon name="import" size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text-primary)" }}>
                  Import Monarch / CSV
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>
                  Migrate history from Monarch Money, CSV, or OFX/QFX
                </div>
              </div>
            </button>
          </div>
        </section>
      )}

      {isVaultUnavailable ? null : isEmptyVault ? (
        <details className="dashboard-preview">
          <summary>Preview dashboard</summary>
          {panels}
        </details>
      ) : loaded ? panels : <div role="status">Loading dashboard…</div>}
    </div>
  );
};
