import { BalanceSky } from "../shared/BalanceSky";
import React, { useEffect, useState } from "react";
import { api, ApiError } from "../../contracts/api";
import type {
  Account,
  CashFlowReport,
  Connection,
  NetWorthPoint,
  RecurringSeries,
} from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { CACHE_KEYS, getCached, setCached } from "../../state/dataCache";
import { formatYearMonth, getCurrentYearMonth } from "../../utils/date";
import { Icon } from "../shared/Icon";
import { MoneyCell } from "../shared/MoneyCell";
import { NetWorthChart, type NetWorthTimeframe } from "../shared/NetWorthChart";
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
    enterInteractiveDemo,
    sandboxBusy,
    loadSampleData,
    navigateToTransactions,
    openManualAccountModal,
    openConnectionModal,
    vaultConnectionPhase,
    connectingVaultName,
    beginVaultConnectionWatch,
  } = useApp();

  const currentMonth = getCurrentYearMonth();
  const cachedAccounts = getCached<Account[]>(CACHE_KEYS.accounts);
  const cachedNetWorth = getCached<NetWorthPoint[]>(CACHE_KEYS.netWorth(12));
  const cachedConnections = getCached<Connection[]>(CACHE_KEYS.connections);
  const cachedCashFlow = getCached<CashFlowReport>(CACHE_KEYS.cashFlow(currentMonth));
  const cachedRecurring = getCached<RecurringSeries[]>(CACHE_KEYS.recurring);
  const hasWarmCache = cachedAccounts !== undefined && cachedNetWorth !== undefined;

  const [accounts, setAccounts] = useState<Account[]>(() => cachedAccounts ?? []);
  const [netWorth, setNetWorth] = useState<NetWorthPoint[]>(() => cachedNetWorth ?? []);
  const [connections, setConnections] = useState<Connection[]>(() => cachedConnections ?? []);
  const [cashFlow, setCashFlow] = useState<CashFlowReport | null>(() => cachedCashFlow ?? null);
  const [recurring, setRecurring] = useState<RecurringSeries[]>(() => cachedRecurring ?? []);
  const [vaultState, setVaultState] = useState<VaultConnectionState>("ready");
  const [vaultMessage, setVaultMessage] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(() => hasWarmCache);

  const [timeframe, setTimeframe] = useState<NetWorthTimeframe>("1Y");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [accts, nw, conns, cf, rec] = await Promise.all([
          api.getAccounts(),
          api.getNetWorth(12),
          api.getConnections(),
          api.getCashFlow(currentMonth),
          api.getRecurring(),
        ]);
        if (cancelled) return;
        setCached(CACHE_KEYS.accounts, accts);
        setCached(CACHE_KEYS.netWorth(12), nw);
        setCached(CACHE_KEYS.connections, conns);
        setCached(CACHE_KEYS.cashFlow(currentMonth), cf);
        setCached(CACHE_KEYS.recurring, rec);
        setAccounts(accts);
        setNetWorth(nw);
        setConnections(conns);
        setCashFlow(cf);
        setRecurring(rec);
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
              key={r.id} className="dashboard-row bill-row"
            >
              <span className="bill-mark" aria-hidden="true">{r.merchant_name.slice(0, 1)}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 500, fontSize: 12 }}>{r.merchant_name}</div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }} className="tabular-nums">
                  Due <time dateTime={r.next_expected_date}>{new Date(r.next_expected_date + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}</time> · {r.cadence}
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
      <div className="dashboard-primary">
        <div className="card portfolio">
          <BalanceSky />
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

          <NetWorthChart key={timeframe} points={netWorth} timeframe={timeframe} height={224} />

          <div className="balance-breakdown">
            <div>
              <div className="section-label">Assets</div>
              <MoneyCell cents={latestNw?.assets_cents ?? 0} />
            </div>
            <div>
              <div className="section-label">Liabilities</div>
              <MoneyCell cents={-(latestNw?.liabilities_cents ?? 0)} />
            </div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRoute("accounts")}>
              View accounts →
            </button>
          </div>
          <div className="portfolio-links">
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

        <div className="card cash-flow">
          <div className="card-header">
            <div>
              <h2 className="card-title">Cash Flow — {formatYearMonth(cashFlow?.month ?? currentMonth, "long")}</h2>
              <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                Transfers excluded · Select a flow to explore · Savings rate{" "}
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

      </div>
      <div className="dashboard-rail">
        {needsAttention ? connectionHealth : upcomingBills}
        {needsAttention ? upcomingBills : connectionHealth}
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
                  ? "Connecting to your computer…"
                  : vaultState === "not_paired"
                    ? "Step 1 of 2 · Link your computer"
                    : "Hearth Vault offline"}
              </span>
              <h2 className="card-title" style={{ fontSize: 18, marginTop: 4 }}>
                {isVaultConnecting
                  ? `Connecting to ${connectingVaultName ?? "your Hearth Vault"}…`
                  : vaultState === "not_paired"
                    ? "Link your computer to get started"
                    : "Your Hearth Vault is currently offline"}
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-secondary)", maxWidth: 640, lineHeight: 1.55 }}>
                {isVaultConnecting
                  ? "Pairing is confirmed. Waiting for Hearth Vault on your computer to finish connecting — your dashboard will load automatically."
                  : vaultState === "not_paired"
                    ? "Your accounts and transactions stay encrypted on your own Mac or Windows computer — never stored in the cloud. Link Hearth Vault once, then connect your banks or import your history."
                    : (vaultMessage ?? "Open Hearth Vault on your computer to reconnect your encrypted ledger.")}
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
              {!isVaultConnecting && vaultState === "not_paired" && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="vault-try-demo-btn"
                  onClick={enterInteractiveDemo}
                >
                  <Icon name="sparkles" size={12} /> Try Interactive Demo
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
                    ? "Link Hearth Vault →"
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
                <span>{vaultState === "not_paired" ? "Link computer" : "Open Hearth Vault"}</span>
              </div>
              <p className="setup-checklist-desc">
                {vaultState === "not_paired"
                  ? "Download Hearth Vault for Mac or Windows and click Connect in Browser."
                  : "Open Hearth Vault from your menu bar or System Tray to resume syncing."}
              </p>
            </li>

            <li className="setup-checklist-item">
              <div className="setup-checklist-head">
                <span className="vault-step-badge">3</span>
                <span>Add accounts</span>
              </div>
              <p className="setup-checklist-desc">
                Connect your banks automatically, drop in a Monarch/CSV export, or track manually.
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

      {/* Empty Vault Onboarding Hero */}
      {isEmptyVault && (
        <section className="onboarding-hero" aria-label="Welcome to Hearth Money">
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <span className="badge badge-local" style={{ marginBottom: 8 }}>
                <Icon name="shield" size={11} />{" "}
                {edition === "saas" && !demoMode
                  ? "Computer linked · Ready for accounts"
                  : "Encrypted vault ready"}
              </span>
              <h2 className="card-title" style={{ fontSize: 19, marginTop: 4 }}>
                Welcome to Hearth Money — Get Started
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-secondary)", maxWidth: 620, lineHeight: 1.5 }}>
                Bring in your accounts to see net worth, cash flow, and upcoming bills. Everything stays encrypted on your own device.
              </p>
            </div>
            {canSeedSample && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void loadSampleData()}
                disabled={sandboxBusy}
              >
                <Icon name="database" size={12} />{" "}
                {sandboxBusy ? "Loading Sample Data..." : "Load 12-Month Sample Data"}
              </button>
            )}
          </div>

          <div className="onboarding-grid onboarding-grid-3">
            <button type="button" className="onboarding-tile featured" onClick={openConnectionModal}>
              <span className="empty-state-icon" style={{ background: "var(--green-soft)", color: "var(--green)" }}>
                <Icon name="accounts" size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text-primary)" }}>
                  Connect a Bank
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.45 }}>
                  Sync checking, credit cards, and investments automatically with read-only access
                </div>
              </div>
            </button>

            <button type="button" className="onboarding-tile" onClick={() => setRoute("import")}>
              <span className="empty-state-icon">
                <Icon name="import" size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text-primary)" }}>
                  Import Monarch, CSV, or OFX
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.45 }}>
                  Drop a Monarch Money export or bank statement to import years of history
                </div>
              </div>
            </button>

            <button type="button" className="onboarding-tile" onClick={openManualAccountModal}>
              <span className="empty-state-icon">
                <Icon name="plus" size={16} />
              </span>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text-primary)" }}>
                  Add Manual Account
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.45 }}>
                  Track home equity, cash savings, brokerage, or loans without linking a bank
                </div>
              </div>
            </button>
          </div>
        </section>
      )}

      {isVaultUnavailable || isEmptyVault ? null : loaded ? (
        panels
      ) : (
        <div className="dashboard-panels" role="status" aria-label="Loading dashboard">
          <div className="dashboard-primary">
            <div className="card skeleton-card">
              <div className="skeleton-line" style={{ width: 140, height: 12 }} />
              <div className="skeleton-line" style={{ width: 220, height: 34, marginTop: 10 }} />
              <div className="skeleton-block" style={{ height: 210, marginTop: 18 }} />
            </div>
            <div className="card skeleton-card">
              <div className="skeleton-line" style={{ width: 180, height: 14 }} />
              <div className="skeleton-block" style={{ height: 170, marginTop: 14 }} />
            </div>
          </div>
          <div className="dashboard-rail">
            <div className="card skeleton-card">
              <div className="skeleton-line" style={{ width: 130, height: 14 }} />
              <div className="skeleton-block" style={{ height: 120, marginTop: 14 }} />
            </div>
            <div className="card skeleton-card">
              <div className="skeleton-line" style={{ width: 130, height: 14 }} />
              <div className="skeleton-block" style={{ height: 120, marginTop: 14 }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
