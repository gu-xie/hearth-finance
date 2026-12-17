import React, { useEffect, useState } from "react";
import { api } from "../../contracts/api";
import type {
  AiStatus,
  DecisionResponse,
  NetworkLogEntry,
  PrivacyScope,
  User,
} from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";
import { PrivacyBadge } from "../shared/PrivacyBadge";

export const SettingsPage: React.FC = () => {
  const { refreshTick, triggerRefresh, pushToast } = useApp();
  const [users, setUsers] = useState<User[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [networkLog, setNetworkLog] = useState<NetworkLogEntry[]>([]);
  const [scopeFilter, setScopeFilter] = useState<PrivacyScope | "all">("all");
  const [testResult, setTestResult] = useState<DecisionResponse | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [u, ai, logs] = await Promise.all([
        api.getHouseholdUsers(),
        api.getAiStatus(),
        api.getNetworkLog(scopeFilter),
      ]);
      if (!cancelled) {
        setUsers(u);
        setAiStatus(ai);
        setNetworkLog(logs);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, scopeFilter]);

  const handleToggleLocalOnly = async () => {
    if (!aiStatus) return;
    const next = !aiStatus.local_only_mode;
    await api.setLocalOnlyMode(next);
    triggerRefresh();
    pushToast(
      next
        ? "Local-Only Mode enabled — external_host calls are now blocked"
        : "Local-Only Mode disabled — external connectors allowed",
    );
  };

  const handleTestDecision = async () => {
    setTesting(true);
    try {
      const res = await api.testAiDecision({
        task: "categorize_transaction",
        kind: "choice",
        prompt: "Merchant: BLUE BOTTLE COFFEE | Raw: SQ *BLUE BOTTLE | Amount: -$6.75",
        labels: ["Coffee & Cafes", "Dining", "Groceries", "Shopping"],
      });
      setTestResult(res);
      triggerRefresh();
      pushToast(`Decision test passed in ${res.latency_ms}ms (${res.label})`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Local-Only Mode & Privacy Hard Rules */}
      <div className="card">
        <div className="card-header" style={{ marginBottom: 6 }}>
          <div>
            <h2 className="card-title">Local-Only Privacy Guard</h2>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              When enabled, any outbound request targeting an <code>external_host</code> is blocked before leaving the
              server and logged below.
            </div>
          </div>
          <button
            type="button"
            className={`btn ${aiStatus?.local_only_mode ? "btn-primary" : ""}`}
            onClick={() => void handleToggleLocalOnly()}
            aria-pressed={Boolean(aiStatus?.local_only_mode)}
          >
            <Icon name="lock" size={13} />
            {aiStatus?.local_only_mode ? "Local-Only Mode: ON" : "Local-Only Mode: OFF"}
          </button>
        </div>
      </div>

      {/* AI Decision & Insights Profile Cards */}
      <div className="grid-3">
        {aiStatus &&
          [aiStatus.decision_profile, aiStatus.insights_profile, aiStatus.shadow_profile]
            .filter((p): p is NonNullable<typeof p> => Boolean(p))
            .map((prof) => (
              <div key={prof.id} className="card card-compact">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <span className="section-label">{prof.role === "decision" ? "Decision Router" : "Insights LLM"}</span>
                  <PrivacyBadge scope={prof.privacy_scope} host={prof.host} />
                </div>
                <div style={{ fontWeight: 600, fontSize: 14, marginTop: 8 }}>{prof.name}</div>
                <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                  {prof.endpoint}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 4 }}>
                  Model: <code className="mono">{prof.model}</code>
                  {prof.auto_apply_threshold != null && (
                    <span> · Auto-apply ≥ {Math.round(prof.auto_apply_threshold * 100)}%</span>
                  )}
                </div>
                {prof.role === "decision" && (
                  <div style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={testing}
                      onClick={() => void handleTestDecision()}
                    >
                      <Icon name="sparkles" size={12} /> {testing ? "Testing..." : "Test Decision Provider"}
                    </button>
                  </div>
                )}
              </div>
            ))}
      </div>

      {testResult && (
        <div className="card card-compact" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>Test Classification:</strong> {testResult.label} ({Math.round(testResult.confidence * 100)}%) via{" "}
            <code className="mono">{testResult.provider_id}</code> in{" "}
            <span className="tabular-nums mono">{testResult.latency_ms}ms</span>
          </div>
          <PrivacyBadge scope={testResult.privacy_scope} />
        </div>
      )}

      {/* Household Members */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
          <h2 className="card-title">Household Members</h2>
          <span className="section-label">Shared + Private Account Isolation</span>
        </div>
        <table className="data-table">
          <thead>
            <tr>
              <th>Member</th>
              <th>Email</th>
              <th>Role</th>
              <th>Access Scope</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td style={{ fontWeight: 500 }}>{u.display_name}</td>
                <td className="mono" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {u.email}
                </td>
                <td>
                  <span className="badge chip-shared" style={{ textTransform: "capitalize" }}>
                    {u.role}
                  </span>
                </td>
                <td style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  Shared household accounts + own private accounts
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* What Left My Server — Network Audit Log */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div
          className="card-header"
          style={{ padding: "14px 16px 10px", marginBottom: 0, flexWrap: "wrap" }}
        >
          <div>
            <h2 className="card-title">What Left My Server</h2>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Every outbound HTTP request logged with query strings &amp; credentials stripped
            </div>
          </div>

          <div className="segmented" role="tablist" aria-label="Filter network log by privacy scope">
            {(
              [
                ["all", "All"],
                ["on_this_host", "This Server"],
                ["on_your_network", "Your Network"],
                ["external_host", "External"],
                ["blocked", "Blocked"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={scopeFilter === id}
                className={`segmented-btn ${scopeFilter === id ? "active" : ""}`}
                onClick={() => setScopeFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ overflowX: "auto" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Time (UTC)</th>
                <th>Purpose</th>
                <th>Endpoint</th>
                <th>Privacy Scope</th>
                <th className="num">Status</th>
                <th className="num">Bytes (↑/↓)</th>
                <th className="num">Latency</th>
              </tr>
            </thead>
            <tbody>
              {networkLog.map((entry) => (
                <tr key={entry.id}>
                  <td className="mono tabular-nums" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {entry.created_at.slice(11, 19)}
                  </td>
                  <td>
                    <span className="badge chip-shared">{entry.purpose}</span>
                  </td>
                  <td className="mono" style={{ fontSize: 11 }}>
                    <span style={{ color: "var(--text-muted)" }}>{entry.method}</span> {entry.host}
                    {entry.path}
                  </td>
                  <td>
                    <PrivacyBadge scope={entry.privacy_scope} host={entry.host} />
                  </td>
                  <td className="num mono" style={{ fontSize: 12 }}>
                    {entry.status_code ?? "BLOCKED"}
                  </td>
                  <td className="num mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {entry.bytes_sent} / {entry.bytes_received}
                  </td>
                  <td className="num mono" style={{ fontSize: 12 }}>
                    {entry.duration_ms}ms
                  </td>
                </tr>
              ))}
              {networkLog.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ color: "var(--text-muted)", fontSize: 12 }}>
                    No outbound network entries match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
