import React, { useEffect, useState } from "react";
import { api } from "../../contracts/api";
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

export const DashboardPage: React.FC = () => {
  const {
    refreshTick,
    setRoute,
    simulateSync,
    unreviewedCount,
    pushToast,
    currentUser,
    demoMode,
    sandboxBusy,
    loadSampleData,
    navigateToTransactions,
    openManualAccountModal,
    openConnectionModal,
  } = useApp();

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [netWorth, setNetWorth] = useState<NetWorthPoint[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [cashFlow, setCashFlow] = useState<CashFlowReport | null>(null);
  const [recurring, setRecurring] = useState<RecurringSeries[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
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
        setLoaded(true);
      } catch (err) {
        if (!cancelled) {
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

  const isEmptyVault = loaded && accounts.length === 0;
  const canSeedSample = demoMode || currentUser?.role === "admin";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Empty Vault Onboarding Hero (P0-5) */}
      {isEmptyVault && (
        <section className="onboarding-hero" aria-label="Welcome to Hearth Finance">
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <span className="badge badge-local" style={{ marginBottom: 8 }}>
                <Icon name="shield" size={11} /> Local-First SQLCipher Vault Ready
              </span>
              <h2 className="card-title" style={{ fontSize: 18, marginTop: 4 }}>
                Welcome to Hearth Finance — Get Started
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-secondary)", maxWidth: 640 }}>
                Explore all nine views immediately with a reversible 12-month sample dataset, or connect read-only bank feeds and manual accounts.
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
                  <span className="badge badge-local" style={{ fontSize: 10 }}>1-Click</span>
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

      {/* Top Hero Row: Net Worth + Connection Health */}
      <div className="grid-main-aside">
        <div className="card">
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
                    onClick={() => setTimeframe(tf)}
                    style={{ padding: "3px 8px", fontSize: 11 }}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <NetWorthChart points={netWorth} timeframe={timeframe} />

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: 10,
              fontSize: 11,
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

        {/* Connection Health Card */}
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
                  key={c.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                  }}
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
      </div>

      {/* Inline Ask Hearth AI Bar */}
      <div className="card card-compact">
        <form onSubmit={handleAsk} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Icon name="sparkles" size={15} />
          <input
            type="text"
            className="input"
            style={{ flex: 1, minWidth: 220 }}
            placeholder='Ask Hearth (grounded SQLCipher query): "How much did we spend on dining this month?"'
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

      {/* Cash Flow Sankey + Upcoming Bills with Price Hikes */}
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
          {cashFlow && <SankeyChart report={cashFlow} onSelectGroup={handleSankeySelect} />}
        </div>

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
                  key={r.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "7px 8px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                  }}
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
      </div>
    </div>
  );
};
