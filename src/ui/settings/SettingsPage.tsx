import React, { useEffect, useState } from "react";
import { api } from "../../contracts/api";
import type {
  AiProviderProfile,
  AiStatus,
  DecisionResponse,
  DecisionRouterMode,
  NetworkLogEntry,
  PrivacyScope,
  UpdateAiConfig,
  User,
  UserRole,
} from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";
import { PrivacyBadge } from "../shared/PrivacyBadge";

const DECISION_MODES: Array<{ value: DecisionRouterMode; label: string }> = [
  { value: "off", label: "Off (Rules & Triage only)" },
  { value: "jev", label: "Jev" },
  { value: "jev_compatible", label: "Jev-Compatible" },
  { value: "logprob", label: "Logprob" },
  { value: "fallback", label: "Fallback" },
  { value: "compare", label: "Compare (Shadow)" },
];

function normalizeDecisionMode(profile: AiProviderProfile): DecisionRouterMode {
  if (!profile.enabled) return "off";
  const kind = profile.kind.toLowerCase();
  if (kind === "jevcompatible" || kind === "jev_compatible") return "jev_compatible";
  if (kind === "jev" || kind === "logprob" || kind === "fallback" || kind === "compare" || kind === "off") {
    return kind;
  }
  return "jev_compatible";
}

export const SettingsPage: React.FC = () => {
  const {
    currentUser,
    demoMode,
    sandboxStatus,
    sandboxBusy,
    loadSampleData,
    clearSampleData,
    refreshTick,
    triggerRefresh,
    pushToast,
  } = useApp();
  const isAdmin = currentUser?.role === "admin";

  const [users, setUsers] = useState<User[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [networkLog, setNetworkLog] = useState<NetworkLogEntry[]>([]);
  const [scopeFilter, setScopeFilter] = useState<PrivacyScope | "all">("all");
  const [testResult, setTestResult] = useState<DecisionResponse | null>(null);
  const [testing, setTesting] = useState(false);

  // Add Household Member state
  const [memberName, setMemberName] = useState("");
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<UserRole>("member");
  const [memberPassword, setMemberPassword] = useState("");
  const [memberSaving, setMemberSaving] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);

  // AI Provider Configuration Editor state (API keys are never prefilled or displayed)
  const [decisionMode, setDecisionMode] = useState<DecisionRouterMode>("off");
  const [decisionProviderId, setDecisionProviderId] = useState("");
  const [decisionEndpoint, setDecisionEndpoint] = useState("");
  const [decisionModel, setDecisionModel] = useState("");
  const [autoApplyThreshold, setAutoApplyThreshold] = useState("0.85");
  const [decisionApiKey, setDecisionApiKey] = useState("");

  const [insightsEnabled, setInsightsEnabled] = useState(false);
  const [insightsProviderId, setInsightsProviderId] = useState("");
  const [insightsEndpoint, setInsightsEndpoint] = useState("");
  const [insightsModel, setInsightsModel] = useState("");
  const [insightsApiKey, setInsightsApiKey] = useState("");

  const [aiSaving, setAiSaving] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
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
      } catch (err) {
        if (!cancelled) {
          pushToast(err instanceof Error ? err.message : "Failed to load settings");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, scopeFilter, pushToast]);

  useEffect(() => {
    if (!aiStatus) return;
    setDecisionMode(normalizeDecisionMode(aiStatus.decision_profile));
    setDecisionProviderId(
      aiStatus.decision_profile.id === "off" ? "" : aiStatus.decision_profile.id,
    );
    setDecisionEndpoint(aiStatus.decision_profile.endpoint);
    setDecisionModel(aiStatus.decision_profile.model);
    setAutoApplyThreshold(String(aiStatus.decision_profile.auto_apply_threshold ?? 0.85));

    const insActive =
      aiStatus.insights_profile.kind !== "local_grounded" && aiStatus.insights_profile.enabled;
    setInsightsEnabled(insActive);
    setInsightsProviderId(
      aiStatus.insights_profile.id === "mock-insights" ? "local-ollama" : aiStatus.insights_profile.id,
    );
    setInsightsEndpoint(aiStatus.insights_profile.endpoint);
    setInsightsModel(aiStatus.insights_profile.model);
  }, [aiStatus]);

  const handleToggleLocalOnly = async () => {
    if (!aiStatus) return;
    const next = !aiStatus.local_only_mode;
    try {
      await api.setLocalOnlyMode(next);
      triggerRefresh();
      pushToast(
        next
          ? "Local-Only Mode enabled — external_host calls are now blocked"
          : "Local-Only Mode disabled — external connectors allowed",
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update Local-Only Mode");
    }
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
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Decision test failed");
    } finally {
      setTesting(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setMemberError(null);
    const trimmedName = memberName.trim();
    const trimmedEmail = memberEmail.trim();
    if (!trimmedName || !trimmedEmail.includes("@")) {
      setMemberError("Valid display name and email are required.");
      return;
    }
    if (memberPassword.length < 6) {
      setMemberError("Password must be at least 6 characters.");
      return;
    }

    setMemberSaving(true);
    try {
      const created = await api.addHouseholdUser({
        display_name: trimmedName,
        email: trimmedEmail,
        role: memberRole,
        password: memberPassword,
      });
      setMemberName("");
      setMemberEmail("");
      setMemberRole("member");
      setMemberPassword("");
      triggerRefresh();
      pushToast(`Added household member ${created.display_name}`);
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : "Failed to add household member");
    } finally {
      setMemberSaving(false);
    }
  };

  const handleSaveAiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setAiError(null);

    const threshold = Number(autoApplyThreshold);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      setAiError("Auto-apply threshold must be between 0.0 and 1.0.");
      return;
    }

    const payload: UpdateAiConfig = {
      decision_mode: decisionMode,
      auto_apply_threshold: threshold,
      insights_enabled: insightsEnabled,
    };
    if (decisionProviderId.trim()) payload.decision_provider_id = decisionProviderId.trim();
    if (decisionEndpoint.trim()) payload.decision_endpoint = decisionEndpoint.trim();
    if (decisionModel.trim()) payload.decision_model = decisionModel.trim();
    if (decisionApiKey.trim()) payload.decision_api_key = decisionApiKey.trim();

    if (insightsProviderId.trim()) payload.insights_provider_id = insightsProviderId.trim();
    if (insightsEndpoint.trim()) payload.insights_endpoint = insightsEndpoint.trim();
    if (insightsModel.trim()) payload.insights_model = insightsModel.trim();
    if (insightsApiKey.trim()) payload.insights_api_key = insightsApiKey.trim();

    setAiSaving(true);
    try {
      const updated = await api.updateAiConfig(payload);
      setDecisionApiKey("");
      setInsightsApiKey("");
      setAiStatus(updated);
      triggerRefresh();
      pushToast("Saved AI provider configuration");
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "Failed to update AI configuration");
    } finally {
      setAiSaving(false);
    }
  };

  const localOnlyOn = Boolean(aiStatus?.local_only_mode);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Local-Only Mode & Privacy Hard Rules (True Pill Switch) */}
      <div className="card">
        <div className="card-header" style={{ marginBottom: 4 }}>
          <div>
            <h2 className="card-title">Local-Only Privacy Guard</h2>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              When enabled, any outbound request targeting an <code>external_host</code> is blocked before leaving the
              server and logged below.
            </div>
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
            <span
              className={`badge ${localOnlyOn ? "badge-local" : "chip-shared"}`}
              style={{ fontSize: 11 }}
            >
              <Icon name="lock" size={11} />
              {localOnlyOn ? "Local-Only: ON" : "Local-Only: OFF"}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={localOnlyOn}
              aria-label="Toggle Local-Only Mode"
              className={`toggle-switch ${localOnlyOn ? "checked" : ""}`}
              onClick={() => void handleToggleLocalOnly()}
              disabled={!isAdmin}
              title={isAdmin ? "Toggle Local-Only Mode" : "Household admin role required"}
            >
              <span className="toggle-switch-thumb" />
            </button>
          </div>
        </div>
      </div>

      {/* AI Decision & Insights Profile Cards (Balanced 3-Col Grid — P1-5) */}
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
                  {prof.endpoint || "Disabled"}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 4 }}>
                  Model: <code className="mono">{prof.model || "—"}</code>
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

        {/* 3rd Policy Card when no shadow profile is active (eliminates 2-of-3 blank void) */}
        {aiStatus && !aiStatus.shadow_profile && (
          <div className="card card-compact" data-testid="external-cloud-policy-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <span className="section-label">External Cloud API</span>
              <PrivacyBadge scope={localOnlyOn ? "blocked" : "on_this_host"} />
            </div>
            <div style={{ fontWeight: 600, fontSize: 14, marginTop: 8 }}>
              {localOnlyOn ? "External Cloud API (Blocked)" : "No Cloud AI Configured"}
            </div>
            <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
              {localOnlyOn ? "All external_host egress blocked" : "Zero financial data leaves server"}
            </div>
            <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 4 }}>
              Optional BYO cloud providers only send anonymized category/merchant summaries when explicitly enabled.
            </div>
          </div>
        )}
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

      {/* Sample / Sandbox Data Management Card (Admin, Non-Demo) */}
      {isAdmin && !demoMode && (
        <div className="card" data-testid="sandbox-settings-card">
          <div className="card-header" style={{ marginBottom: 8 }}>
            <div>
              <h2 className="card-title">Sample / Sandbox Dataset</h2>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                Populate a reversible 12-month household dataset to explore charts, triage AI scores, and Spend Pulse. Clearing removes only sample records and never touches real accounts or sessions.
              </div>
            </div>
            <span className={`badge ${sandboxStatus?.has_sample_data ? "badge-cloud" : "chip-shared"}`}>
              <Icon name="database" size={11} />
              {sandboxStatus?.has_sample_data ? "Sample Data Active" : "Clean Vault"}
            </span>
          </div>

          {sandboxStatus?.has_sample_data && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <span className="badge chip-shared tabular-nums">
                {sandboxStatus.sample_accounts} sample accounts
              </span>
              <span className="badge chip-shared tabular-nums">
                {sandboxStatus.sample_transactions} sample transactions
              </span>
              <span className="badge chip-shared tabular-nums">
                {sandboxStatus.sample_connections} sample connections
              </span>
            </div>
          )}

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void loadSampleData()}
              disabled={sandboxBusy}
            >
              <Icon name="database" size={12} />
              {sandboxBusy ? "Working..." : "Load 12-Month Sample Data"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => void clearSampleData()}
              disabled={sandboxBusy || !sandboxStatus?.has_sample_data}
            >
              <Icon name="trash" size={12} />
              Clear Sample Data
            </button>
          </div>
        </div>
      )}

      {/* AI Provider Configuration Editor (Admin) */}
      {isAdmin && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">AI Provider Configuration</h2>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                API keys are stored exclusively in the SQLCipher envelope vault and are never prefilled or displayed.
              </div>
            </div>
          </div>

          {aiError && (
            <div className="auth-alert" role="alert" style={{ marginBottom: 12 }}>
              {aiError}
            </div>
          )}

          <form onSubmit={(e) => void handleSaveAiConfig(e)} noValidate style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="grid-2">
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="section-label">Decision Router</div>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Decision Mode</span>
                  <select
                    className="select"
                    value={decisionMode}
                    onChange={(e) => setDecisionMode(e.target.value as DecisionRouterMode)}
                  >
                    {DECISION_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Decision Provider ID</span>
                  <input
                    type="text"
                    className="input"
                    placeholder="local-clef"
                    value={decisionProviderId}
                    onChange={(e) => setDecisionProviderId(e.target.value)}
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Decision Endpoint</span>
                  <input
                    type="url"
                    className="input mono"
                    placeholder="http://127.0.0.1:8787/v1/decide"
                    value={decisionEndpoint}
                    onChange={(e) => setDecisionEndpoint(e.target.value)}
                  />
                </label>

                <div className="grid-2">
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                    <span className="section-label">Decision Model</span>
                    <input
                      type="text"
                      className="input mono"
                      placeholder="clef-finance-v1"
                      value={decisionModel}
                      onChange={(e) => setDecisionModel(e.target.value)}
                    />
                  </label>

                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                    <span className="section-label">Auto-Apply Threshold</span>
                    <input
                      type="number"
                      step="0.05"
                      min="0"
                      max="1"
                      className="input tabular-nums"
                      value={autoApplyThreshold}
                      onChange={(e) => setAutoApplyThreshold(e.target.value)}
                    />
                  </label>
                </div>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Decision API Key (Optional)</span>
                  <input
                    type="password"
                    className="input mono"
                    placeholder="Leave blank to keep existing vault key"
                    value={decisionApiKey}
                    onChange={(e) => setDecisionApiKey(e.target.value)}
                    autoComplete="new-password"
                  />
                </label>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="section-label">Insights LLM</div>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12, paddingTop: 6 }}>
                  <input
                    type="checkbox"
                    checked={insightsEnabled}
                    onChange={(e) => setInsightsEnabled(e.target.checked)}
                  />
                  <span>Enable External / LAN Insights LLM</span>
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Insights Provider ID</span>
                  <input
                    type="text"
                    className="input"
                    placeholder="local-ollama"
                    value={insightsProviderId}
                    onChange={(e) => setInsightsProviderId(e.target.value)}
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Insights Endpoint</span>
                  <input
                    type="url"
                    className="input mono"
                    placeholder="http://127.0.0.1:11434/v1"
                    value={insightsEndpoint}
                    onChange={(e) => setInsightsEndpoint(e.target.value)}
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Insights Model</span>
                  <input
                    type="text"
                    className="input mono"
                    placeholder="qwen2.5:7b-instruct"
                    value={insightsModel}
                    onChange={(e) => setInsightsModel(e.target.value)}
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Insights API Key (Optional)</span>
                  <input
                    type="password"
                    className="input mono"
                    placeholder="Leave blank to keep existing vault key"
                    value={insightsApiKey}
                    onChange={(e) => setInsightsApiKey(e.target.value)}
                    autoComplete="new-password"
                  />
                </label>
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="submit" className="btn btn-primary" disabled={aiSaving}>
                {aiSaving ? "Saving AI Config..." : "Save AI Configuration"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Household Members */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
          <h2 className="card-title">Household Members</h2>
          <span className="section-label">Shared + Private Account Isolation</span>
        </div>
        <div style={{ overflowX: "auto" }}>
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

        {isAdmin && (
          <div style={{ padding: "14px 16px", borderTop: "1px solid var(--border-hairline)" }}>
            <div className="section-label" style={{ marginBottom: 10 }}>
              Add Household Member
            </div>
            {memberError && (
              <div className="auth-alert" role="alert" style={{ marginBottom: 10 }}>
                {memberError}
              </div>
            )}
            <form
              onSubmit={(e) => void handleAddMember(e)}
              noValidate
              style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8, alignItems: "end" }}
            >
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Display Name</span>
                <input
                  type="text"
                  className="input"
                  placeholder="Jordan Lee"
                  value={memberName}
                  onChange={(e) => setMemberName(e.target.value)}
                  required
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Email</span>
                <input
                  type="email"
                  className="input"
                  placeholder="member@example.com"
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                  required
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Role</span>
                <select
                  className="select"
                  value={memberRole}
                  onChange={(e) => setMemberRole(e.target.value as UserRole)}
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Password</span>
                <input
                  type="password"
                  className="input"
                  placeholder="Min 6 characters"
                  value={memberPassword}
                  onChange={(e) => setMemberPassword(e.target.value)}
                  autoComplete="new-password"
                  minLength={6}
                  required
                />
              </label>

              <button type="submit" className="btn btn-primary" disabled={memberSaving}>
                <Icon name="plus" size={12} />
                {memberSaving ? "Adding..." : "Add Member"}
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Data Export */}
      <div className="card">
        <div className="card-header" style={{ marginBottom: 4 }}>
          <div>
            <h2 className="card-title">Data Export &amp; Portability</h2>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              Export your visible household accounts, transactions, categories, and rules at any time.
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <a
              className="btn btn-sm"
              href={api.getExportJsonUrl()}
              download="hearth-export.json"
            >
              <Icon name="import" size={12} />
              Export JSON
            </a>
            <a
              className="btn btn-sm"
              href={api.getExportCsvUrl()}
              download="hearth-transactions.csv"
            >
              <Icon name="import" size={12} />
              Export CSV
            </a>
          </div>
        </div>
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
