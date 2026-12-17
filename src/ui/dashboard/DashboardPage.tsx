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
import { PrivacyBadge } from "../shared/PrivacyBadge";
import { SankeyChart } from "../shared/SankeyChart";
import { VariancePill } from "../shared/VariancePill";

export const DashboardPage: React.FC = () => {
  const { refreshTick, setRoute, simulateSync, unreviewedCount, pushToast } = useApp();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [netWorth, setNetWorth] = useState<NetWorthPoint[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [cashFlow, setCashFlow] = useState<CashFlowReport | null>(null);
  const [recurring, setRecurring] = useState<RecurringSeries[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);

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
      } catch (err) {
        if (!cancelled) {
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

  // Build SVG Net Worth polyline
  const renderNetWorthTrend = () => {
    if (netWorth.length < 2) return null;
    const w = 360;
    const h = 76;
    const vals = netWorth.map((p) => p.net_worth_cents);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(max - min, 1);

    const pts = netWorth
      .map((p, idx) => {
        const x = (idx / (netWorth.length - 1)) * (w - 8) + 4;
        const y = h - 8 - ((p.net_worth_cents - min) / span) * (h - 16);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

    const areaPts = `4,${h - 4} ${pts} ${w - 4},${h - 4}`;

    return (
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: "100%", height: 76, display: "block" }}>
        <polygon points={areaPts} fill="var(--green)" fillOpacity={0.1} />
        <polyline
          points={pts}
          fill="none"
          stroke="var(--green)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </svg>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Top Hero Row: Net Worth + Connection Health */}
      <div className="grid-main-aside">
        <div className="card">
          <div className="card-header">
            <div>
              <div className="section-label">Household Net Worth</div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 4 }}>
                <span className="hero-figure">
                  <MoneyCell cents={latestNw?.net_worth_cents ?? 0} />
                </span>
                <span className="badge badge-local tabular-nums">
                  <MoneyCell cents={nwDelta} showSign /> MoM
                </span>
              </div>
            </div>
            <div style={{ display: "flex", gap: 18, textAlign: "right" }}>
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
          </div>
          {renderNetWorthTrend()}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginTop: 8,
              fontSize: 11,
              color: "var(--text-muted)",
            }}
          >
            <span>{accounts.length} visible accounts ({accounts.filter((a) => a.visibility === "private").length} private)</span>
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
            <button type="button" className="btn btn-sm" onClick={() => void simulateSync()}>
              <Icon name="refresh" size={12} /> Sync All
            </button>
          </div>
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
                Transfers excluded · Savings rate{" "}
                <strong className="tabular-nums" style={{ color: "var(--green)" }}>
                  {cashFlow?.savings_rate_pct ?? 0}%
                </strong>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setRoute("spend-pulse")}>
              Open Spend Pulse →
            </button>
          </div>
          {cashFlow && <SankeyChart report={cashFlow} />}
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">Upcoming Bills &amp; Alerts</h2>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRoute("recurring")}>
              All ({recurring.length})
            </button>
          </div>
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
        </div>
      </div>
    </div>
  );
};
