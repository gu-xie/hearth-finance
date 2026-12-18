import { BalanceSky } from "../shared/BalanceSky";
import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../contracts/api";
import type {
  Account,
  AccountType,
  AccountVisibility,
  Connection,
  ConnectorKind,
} from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";
import { formatCents, MoneyCell } from "../shared/MoneyCell";

interface CredentialFieldDef {
  key: string;
  label: string;
  placeholder: string;
  kind: "text" | "password" | "textarea";
}

const CONNECTOR_CREDENTIALS: Record<ConnectorKind, CredentialFieldDef[]> = {
  simplefin: [
    {
      key: "access_url",
      label: "SimpleFIN Access URL",
      placeholder: "https://...@beta-bridge.simplefin.org/simplefin",
      kind: "password",
    },
  ],
  teller: [
    {
      key: "access_token",
      label: "Teller Access Token",
      placeholder: "token_...",
      kind: "password",
    },
    {
      key: "cert_pem",
      label: "Client Certificate (cert_pem)",
      placeholder: "-----BEGIN CERTIFICATE-----",
      kind: "textarea",
    },
    {
      key: "key_pem",
      label: "Private Key (key_pem)",
      placeholder: "-----BEGIN PRIVATE KEY-----",
      kind: "textarea",
    },
  ],
  plaid: [
    {
      key: "client_id",
      label: "Plaid Client ID",
      placeholder: "Plaid client_id",
      kind: "text",
    },
    {
      key: "secret",
      label: "Plaid Secret",
      placeholder: "Plaid secret",
      kind: "password",
    },
    {
      key: "access_token",
      label: "Plaid Access Token",
      placeholder: "access-...",
      kind: "password",
    },
  ],
  manual: [],
  import: [],
};

const LIABILITY_TYPES = new Set<AccountType>(["credit", "loan", "mortgage"]);

const ACCOUNT_TYPES: Array<{ value: AccountType; label: string }> = [
  { value: "checking", label: "Checking" },
  { value: "savings", label: "Savings" },
  { value: "investment", label: "Investment / Brokerage" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Asset / Property / Other" },
  { value: "credit", label: "Credit Card (Liability)" },
  { value: "loan", label: "Loan (Liability)" },
  { value: "mortgage", label: "Mortgage (Liability)" },
];

export const AccountsPage: React.FC = () => {
  const {
    refreshTick,
    triggerRefresh,
    simulateSync,
    pushToast,
    navigateToTransactions,
    manualAccountModalOpen,
    setManualAccountModalOpen,
    connectionModalOpen,
    setConnectionModalOpen,
  } = useApp();

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [showHidden, setShowHidden] = useState(false);

  // Add Connection Modal state
  const [connectorKind, setConnectorKind] = useState<ConnectorKind>("simplefin");
  const [displayName, setDisplayName] = useState("");
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [savingConn, setSavingConn] = useState(false);
  const [connModalError, setConnModalError] = useState<string | null>(null);

  // Add Manual Account Modal state
  const [acctName, setAcctName] = useState("");
  const [acctInstitution, setAcctInstitution] = useState("");
  const [acctType, setAcctType] = useState<AccountType>("checking");
  const [acctVisibility, setAcctVisibility] = useState<AccountVisibility>("shared");
  const [acctBalanceStr, setAcctBalanceStr] = useState("");
  const [savingAcct, setSavingAcct] = useState(false);
  const [acctModalError, setAcctModalError] = useState<string | null>(null);

  // Inline balance editing & delete confirmations
  const [editingBalanceId, setEditingBalanceId] = useState<string | null>(null);
  const [editingBalanceVal, setEditingBalanceVal] = useState("");
  const [savingBalance, setSavingBalance] = useState(false);
  const [confirmDeleteAcctId, setConfirmDeleteAcctId] = useState<string | null>(null);
  const [confirmDeleteConnId, setConfirmDeleteConnId] = useState<string | null>(null);
  const [busyConnId, setBusyConnId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [accts, conns] = await Promise.all([api.getAccounts(), api.getConnections()]);
        if (!cancelled) {
          setAccounts(accts);
          setConnections(conns);
        }
      } catch (err) {
        if (!cancelled) {
          pushToast(err instanceof Error ? err.message : "Failed to load accounts");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, pushToast]);

  const hiddenCount = useMemo(() => accounts.filter((a) => a.is_hidden).length, [accounts]);
  const displayedAccounts = useMemo(
    () => (showHidden ? accounts : accounts.filter((a) => !a.is_hidden)),
    [accounts, showHidden],
  );

  const assets = useMemo(
    () => displayedAccounts.filter((a) => !LIABILITY_TYPES.has(a.account_type)),
    [displayedAccounts],
  );
  const liabilities = useMemo(
    () => displayedAccounts.filter((a) => LIABILITY_TYPES.has(a.account_type)),
    [displayedAccounts],
  );

  // Totals always reflect active (non-hidden) accounts
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.is_hidden), [accounts]);
  const totalAssets = useMemo(
    () =>
      activeAccounts
        .filter((a) => !LIABILITY_TYPES.has(a.account_type))
        .reduce((s, a) => s + a.current_balance_cents, 0),
    [activeAccounts],
  );
  const totalLiabilities = useMemo(
    () =>
      activeAccounts
        .filter((a) => LIABILITY_TYPES.has(a.account_type))
        .reduce((s, a) => s + a.current_balance_cents, 0),
    [activeAccounts],
  );
  const netWorthCents = totalAssets + totalLiabilities;
  const grossScale = Math.max(Math.abs(totalAssets) + Math.abs(totalLiabilities), 1);
  const assetsPct = Math.round((Math.max(0, totalAssets) / grossScale) * 100);
  const liabilitiesPct = Math.max(0, 100 - assetsPct);

  const toggleVisibility = async (acct: Account) => {
    const next = acct.visibility === "shared" ? "private" : "shared";
    try {
      await api.updateAccount(acct.id, { visibility: next });
      triggerRefresh();
      pushToast(`${acct.name} is now ${next}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update account visibility");
    }
  };

  const toggleHidden = async (acct: Account) => {
    const next = !acct.is_hidden;
    try {
      await api.updateAccount(acct.id, { is_hidden: next });
      triggerRefresh();
      pushToast(next ? `Hid ${acct.name} from net worth` : `Restored ${acct.name}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update account");
    }
  };

  const startBalanceEdit = (acct: Account) => {
    setEditingBalanceId(acct.id);
    setEditingBalanceVal((acct.current_balance_cents / 100).toFixed(2));
    setConfirmDeleteAcctId(null);
  };

  const saveBalanceEdit = async (acct: Account) => {
    const parsed = Number.parseFloat(editingBalanceVal.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(parsed)) {
      pushToast("Enter a valid dollar balance");
      return;
    }
    const nextCents = Math.round(parsed * 100);
    setSavingBalance(true);
    try {
      await api.updateAccount(acct.id, { current_balance_cents: nextCents });
      setEditingBalanceId(null);
      triggerRefresh();
      pushToast(`Updated ${acct.name} balance to ${formatCents(nextCents)}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update balance");
    } finally {
      setSavingBalance(false);
    }
  };

  const handleDeleteAccount = async (acct: Account) => {
    try {
      await api.deleteAccount(acct.id);
      setConfirmDeleteAcctId(null);
      triggerRefresh();
      pushToast(`Deleted account ${acct.name}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to delete account");
    }
  };

  const handleSyncOne = async (conn: Connection) => {
    setBusyConnId(conn.id);
    try {
      const res = await api.syncConnection(conn.id);
      triggerRefresh();
      pushToast(
        `Synced ${conn.display_name}: +${res.added} new, ${res.updated_accounts} updated`,
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : `Failed to sync ${conn.display_name}`);
    } finally {
      setBusyConnId(null);
    }
  };

  const handleCheckHealth = async (conn: Connection) => {
    setBusyConnId(conn.id);
    try {
      const health = await api.checkConnectionHealth(conn.id);
      triggerRefresh();
      pushToast(
        `${conn.display_name}: ${health.status} (${health.latency_ms}ms)${health.message ? ` — ${health.message}` : ""}`,
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : `Health check failed for ${conn.display_name}`);
    } finally {
      setBusyConnId(null);
    }
  };

  const handleDeleteConnection = async (conn: Connection) => {
    setBusyConnId(conn.id);
    try {
      await api.deleteConnection(conn.id);
      setConfirmDeleteConnId(null);
      triggerRefresh();
      pushToast(`Removed connection ${conn.display_name}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to remove connection");
    } finally {
      setBusyConnId(null);
    }
  };

  const closeConnModal = () => {
    setConnectionModalOpen(false);
    setDisplayName("");
    setCredentials({});
    setConnModalError(null);
  };

  const closeManualModal = () => {
    setManualAccountModalOpen(false);
    setAcctName("");
    setAcctInstitution("");
    setAcctType("checking");
    setAcctVisibility("shared");
    setAcctBalanceStr("");
    setAcctModalError(null);
  };

  const handleAddConnector = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setConnModalError(null);

    const fields = CONNECTOR_CREDENTIALS[connectorKind] ?? [];
    const filteredCreds: Record<string, string> = {};
    for (const field of fields) {
      const val = credentials[field.key]?.trim();
      if (val) {
        filteredCreds[field.key] = val;
      }
    }

    setSavingConn(true);
    try {
      await api.addConnection({
        connector_kind: connectorKind,
        display_name: displayName.trim(),
        credentials: Object.keys(filteredCreds).length > 0 ? filteredCreds : undefined,
      });
      closeConnModal();
      triggerRefresh();
      pushToast(`Added read-only ${connectorKind} connection (credentials stored in encrypted vault)`);
    } catch (err) {
      setConnModalError(err instanceof Error ? err.message : "Failed to add connection");
    } finally {
      setSavingConn(false);
    }
  };

  const handleAddManualAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAcctModalError(null);
    const trimmedName = acctName.trim();
    const trimmedInst = acctInstitution.trim() || "Manual";
    if (!trimmedName) {
      setAcctModalError("Account name is required.");
      return;
    }

    const parsedBal = acctBalanceStr.trim()
      ? Number.parseFloat(acctBalanceStr.replace(/[$,\s]/g, ""))
      : 0;
    if (!Number.isFinite(parsedBal)) {
      setAcctModalError("Enter a valid starting balance.");
      return;
    }

    const isLiability = LIABILITY_TYPES.has(acctType);
    const rawCents = Math.round(parsedBal * 100);
    const current_balance_cents = isLiability && rawCents > 0 ? -rawCents : rawCents;

    setSavingAcct(true);
    try {
      await api.createManualAccount({
        name: trimmedName,
        institution_name: trimmedInst,
        account_type: acctType,
        visibility: acctVisibility,
        current_balance_cents,
      });
      closeManualModal();
      triggerRefresh();
      pushToast(`Created manual account ${trimmedName}`);
    } catch (err) {
      setAcctModalError(err instanceof Error ? err.message : "Failed to create account");
    } finally {
      setSavingAcct(false);
    }
  };

  const renderGroup = (title: string, items: Account[], totalCents: number, emptyDesc: string) => (
    <div className="card" style={{ padding: 0, overflow: "hidden" }}>
      <div className="card-header" style={{ padding: "14px 16px 10px", marginBottom: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h2 className="card-title">{title}</h2>
          <span className="badge chip-shared tabular-nums">{items.length}</span>
        </div>
        <span style={{ fontWeight: 600 }}>
          <MoneyCell cents={totalCents} />
        </span>
      </div>

      {items.length === 0 ? (
        <div style={{ padding: "0 16px 16px" }}>
          <div className="empty-state" style={{ padding: "20px 14px" }}>
            <div className="empty-state-title">No {title.toLowerCase()} accounts yet</div>
            <div className="empty-state-desc">{emptyDesc}</div>
            <div className="empty-state-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setManualAccountModalOpen(true)}
              >
                <Icon name="plus" size={12} /> Create Manual Account
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Institution</th>
                <th>Type</th>
                <th>Visibility</th>
                <th className="num">Balance</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a) => {
                const isEditing = editingBalanceId === a.id;
                const isConfirmDelete = confirmDeleteAcctId === a.id;
                return (
                  <tr key={a.id} style={{ opacity: a.is_hidden ? 0.58 : 1 }}>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{
                            border: "none",
                            padding: 0,
                            background: "transparent",
                            fontWeight: 500,
                            cursor: "pointer",
                            textAlign: "left",
                            color: "var(--text-primary)",
                          }}
                          onClick={() => {
                            const q = a.name.includes(" ") ? `account:"${a.name}"` : `account:${a.name}`;
                            navigateToTransactions(q, "all");
                          }}
                          title="Filter ledger by this account"
                        >
                          {a.name}
                        </button>
                        {a.is_manual && (
                          <span className="badge chip-shared" style={{ fontSize: 10, padding: "1px 5px" }}>
                            Manual
                          </span>
                        )}
                        {a.is_hidden && (
                          <span className="badge badge-cloud" style={{ fontSize: 10, padding: "1px 5px" }}>
                            Hidden
                          </span>
                        )}
                      </div>
                      {a.mask && (
                        <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                          •••• {a.mask}
                        </div>
                      )}
                    </td>
                    <td style={{ color: "var(--text-secondary)" }}>{a.institution_name}</td>
                    <td>
                      <span className="badge chip-shared" style={{ textTransform: "capitalize" }}>
                        {a.account_type}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`badge ${a.visibility === "private" ? "chip-private" : "chip-shared"}`}
                        style={{ border: "none", cursor: "pointer" }}
                        onClick={() => void toggleVisibility(a)}
                        title="Toggle Shared / Private household visibility"
                      >
                        <Icon name={a.visibility === "private" ? "lock" : "users"} size={11} />
                        <span>{a.visibility === "private" ? "Private" : "Shared"}</span>
                      </button>
                    </td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {isEditing ? (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <input
                            type="number"
                            step="0.01"
                            className="input tabular-nums"
                            style={{ width: 108, padding: "3px 6px", textAlign: "right", fontSize: 12 }}
                            value={editingBalanceVal}
                            onChange={(e) => setEditingBalanceVal(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void saveBalanceEdit(a);
                              if (e.key === "Escape") setEditingBalanceId(null);
                            }}
                            aria-label={`Balance for ${a.name}`}
                            autoFocus
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => void saveBalanceEdit(a)}
                            disabled={savingBalance}
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setEditingBalanceId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <MoneyCell cents={a.current_balance_cents} />
                      )}
                    </td>
                    <td className="num">
                      {isConfirmDelete ? (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => void handleDeleteAccount(a)}
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setConfirmDeleteAcctId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => startBalanceEdit(a)}
                            title="Update balance"
                            aria-label={`Edit balance for ${a.name}`}
                          >
                            <Icon name="edit" size={12} />
                            <span>Balance</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={() => void toggleHidden(a)}
                            title={a.is_hidden ? "Unhide account" : "Hide account"}
                            aria-label={a.is_hidden ? `Unhide ${a.name}` : `Hide ${a.name}`}
                          >
                            <Icon name={a.is_hidden ? "eye" : "eye-off"} size={13} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={() => {
                              setEditingBalanceId(null);
                              setConfirmDeleteAcctId(a.id);
                            }}
                            title="Delete account"
                            aria-label={`Delete ${a.name}`}
                          >
                            <Icon name="trash" size={13} />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Assets vs Liabilities Summary Header */}
      <div className="card balance-sheet" data-theme="dark">
        <BalanceSky />
        <div className="card-header" style={{ marginBottom: 10 }}>
          <div>
            <div className="section-label">Balance Sheet Summary</div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginTop: 4, flexWrap: "wrap" }}>
              <span className="hero-figure">
                <MoneyCell cents={netWorthCents} />
              </span>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Net Worth across {activeAccounts.length} active {activeAccounts.length === 1 ? "account" : "accounts"}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {hiddenCount > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowHidden((s) => !s)}
              >
                <Icon name={showHidden ? "eye-off" : "eye"} size={12} />
                {showHidden ? "Hide" : "Show"} Hidden ({hiddenCount})
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setManualAccountModalOpen(true)}
            >
              <Icon name="plus" size={12} /> Add Manual Account
            </button>
          </div>
        </div>

        <div className="grid-2" style={{ gap: 12, marginBottom: 10 }}>
          <div
            style={{
              padding: "10px 12px",
              borderRadius: "var(--radius-md)",
              background: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div>
              <div className="section-label">Total Assets</div>
              <div className="kpi-figure" style={{ color: "var(--green)", marginTop: 2 }}>
                <MoneyCell cents={totalAssets} />
              </div>
            </div>
            <span className="badge badge-local tabular-nums">{assetsPct}%</span>
          </div>

          <div
            style={{
              padding: "10px 12px",
              borderRadius: "var(--radius-md)",
              background: "var(--bg-canvas)",
              border: "1px solid var(--border-hairline)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div>
              <div className="section-label">Total Liabilities</div>
              <div className="kpi-figure" style={{ marginTop: 2 }}>
                <MoneyCell cents={totalLiabilities} />
              </div>
            </div>
            <span className="badge chip-shared tabular-nums">{liabilitiesPct}%</span>
          </div>
        </div>

        <div className="proportion-bar" role="img" aria-label={`Assets ${assetsPct}% vs Liabilities ${liabilitiesPct}%`}>
          <div className="proportion-bar-assets" style={{ width: `${assetsPct}%` }} />
          <div className="proportion-bar-liabilities" style={{ width: `${liabilitiesPct}%` }} />
        </div>
      </div>

      {/* Connection Health Dashboard */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Connection Health Dashboard</h2>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Strictly read-only feeds · Credentials encrypted via XChaCha20-Poly1305 inside SQLCipher
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void simulateSync()}
              disabled={connections.length === 0}
            >
              <Icon name="refresh" size={12} /> Sync All
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setConnectionModalOpen(true)}>
              <Icon name="plus" size={12} /> Add Connection
            </button>
          </div>
        </div>

        {connections.length === 0 ? (
          <div className="empty-state" style={{ padding: "22px 16px" }}>
            <div className="empty-state-icon">
              <Icon name="refresh" size={16} />
            </div>
            <div className="empty-state-title">No bank connections configured</div>
            <div className="empty-state-desc">
              Connect a read-only SimpleFIN Bridge, Teller mTLS, or Plaid BYO feed to keep balances and transactions in sync automatically.
            </div>
            <div className="empty-state-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setConnectionModalOpen(true)}
              >
                <Icon name="plus" size={12} /> Connect Bank Feed
              </button>
            </div>
          </div>
        ) : (
          <div className="grid-3">
            {connections.map((c) => {
              const isRemote = c.connector_kind !== "manual" && c.connector_kind !== "import";
              const isBusy = busyConnId === c.id;
              const isConfirmRemove = confirmDeleteConnId === c.id;
              return (
                <div
                  key={c.id}
                  style={{
                    padding: 12,
                    borderRadius: "var(--radius-md)",
                    background: "var(--bg-canvas)",
                    border: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 12, minWidth: 0 }}>
                        <span className={`status-dot ${c.status}`} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {c.display_name}
                        </span>
                      </span>
                      <span className="badge chip-shared" style={{ textTransform: "uppercase", fontSize: 10 }}>
                        {c.connector_kind}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: c.last_error ? "var(--amber)" : "var(--text-muted)", marginTop: 6 }}>
                      {c.last_error ? c.last_error : `Last synced ${c.last_sync_at?.slice(0, 16).replace("T", " ") ?? "never"}`}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", gap: 6 }}>
                      {isRemote && (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void handleSyncOne(c)}
                            disabled={isBusy}
                          >
                            <Icon name="refresh" size={11} /> Sync Now
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => void handleCheckHealth(c)}
                            disabled={isBusy}
                          >
                            <Icon name="activity" size={11} /> Test Health
                          </button>
                        </>
                      )}
                    </div>

                    {isConfirmRemove ? (
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => void handleDeleteConnection(c)}
                          disabled={isBusy}
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => setConfirmDeleteConnId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setConfirmDeleteConnId(c.id)}
                        aria-label={`Remove ${c.display_name}`}
                        title="Remove connection"
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {renderGroup(
        "Assets",
        assets,
        totalAssets,
        "Add a checking, savings, investment, cash, or property account to track household assets.",
      )}
      {renderGroup(
        "Liabilities",
        liabilities,
        totalLiabilities,
        "Add a credit card, loan, or mortgage to track balances alongside your assets.",
      )}

      {/* Add Manual Account Modal */}
      {manualAccountModalOpen && (
        <div
          className="overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Add Manual Account"
          onClick={closeManualModal}
        >
          <div
            className="glass-panel"
            style={{ padding: 18, maxWidth: 460, maxHeight: "88vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-header" style={{ marginBottom: 14 }}>
              <div>
                <h2 className="card-title">Add Manual Account</h2>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                  Track cash, investments, real estate, or offline loans locally
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={closeManualModal}
                aria-label="Close manual account modal"
              >
                <Icon name="x" size={14} />
              </button>
            </div>

            {acctModalError && (
              <div className="auth-alert" role="alert" style={{ marginBottom: 12 }}>
                {acctModalError}
              </div>
            )}

            <form onSubmit={(e) => void handleAddManualAccount(e)} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Account Name</span>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g., Emergency High-Yield Savings"
                  value={acctName}
                  onChange={(e) => setAcctName(e.target.value)}
                  autoFocus
                  required
                />
              </label>

              <div className="grid-2" style={{ gap: 10 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Institution</span>
                  <input
                    type="text"
                    className="input"
                    placeholder="e.g., Ally Bank or Manual"
                    value={acctInstitution}
                    onChange={(e) => setAcctInstitution(e.target.value)}
                    required
                  />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Account Type</span>
                  <select
                    className="select"
                    value={acctType}
                    onChange={(e) => setAcctType(e.target.value as AccountType)}
                  >
                    {ACCOUNT_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid-2" style={{ gap: 10, alignItems: "end" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Starting Balance (USD)</span>
                  <input
                    type="number"
                    step="0.01"
                    className="input tabular-nums"
                    placeholder="5000.00"
                    value={acctBalanceStr}
                    onChange={(e) => setAcctBalanceStr(e.target.value)}
                    required
                  />
                </label>

                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="section-label">Household Visibility</span>
                  <div className="segmented" role="group" aria-label="Account visibility">
                    <button
                      type="button"
                      className={`segmented-btn ${acctVisibility === "shared" ? "active" : ""}`}
                      onClick={() => setAcctVisibility("shared")}
                    >
                      Shared
                    </button>
                    <button
                      type="button"
                      className={`segmented-btn ${acctVisibility === "private" ? "active" : ""}`}
                      onClick={() => setAcctVisibility("private")}
                    >
                      Private
                    </button>
                  </div>
                </div>
              </div>

              {LIABILITY_TYPES.has(acctType) && (
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Liability accounts are stored as negative balances in net worth calculations.
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                <button type="button" className="btn" onClick={closeManualModal}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingAcct}>
                  {savingAcct ? "Creating..." : "Create Account"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Connector Setup Modal */}
      {connectionModalOpen && (
        <div
          className="overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Add Bank Connection"
          onClick={closeConnModal}
        >
          <div
            className="glass-panel"
            style={{ padding: 18, maxHeight: "85vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-header">
              <h2 className="card-title">Add Read-Only Bank Connection</h2>
              <button type="button" className="btn btn-ghost btn-icon" onClick={closeConnModal} aria-label="Close modal">
                <Icon name="x" size={14} />
              </button>
            </div>

            {connModalError && (
              <div className="auth-alert" role="alert" style={{ marginBottom: 12 }}>
                {connModalError}
              </div>
            )}

            <form onSubmit={(e) => void handleAddConnector(e)} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Connector Type</span>
                <select
                  className="select"
                  value={connectorKind}
                  onChange={(e) => {
                    setConnectorKind(e.target.value as ConnectorKind);
                    setCredentials({});
                    setConnModalError(null);
                  }}
                >
                  <option value="simplefin">SimpleFIN Bridge (Access URL)</option>
                  <option value="teller">Teller BYO (mTLS Cert + Token)</option>
                  <option value="plaid">Plaid BYO (Client ID + Secret)</option>
                  <option value="manual">Manual Account Feed</option>
                </select>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Connection Name</span>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g., SimpleFIN — Credit Union"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                />
              </label>

              {(CONNECTOR_CREDENTIALS[connectorKind] ?? []).map((field) => (
                <label key={field.key} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">{field.label} (Encrypted at rest)</span>
                  {field.kind === "textarea" ? (
                    <textarea
                      rows={3}
                      className="textarea mono"
                      placeholder={field.placeholder}
                      value={credentials[field.key] ?? ""}
                      onChange={(e) =>
                        setCredentials((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      spellCheck={false}
                      autoComplete="off"
                    />
                  ) : (
                    <input
                      type={field.kind}
                      className="input mono"
                      placeholder={field.placeholder}
                      value={credentials[field.key] ?? ""}
                      onChange={(e) =>
                        setCredentials((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      autoComplete="off"
                    />
                  )}
                </label>
              ))}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                <button type="button" className="btn" onClick={closeConnModal}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingConn}>
                  {savingConn ? "Saving..." : "Save Read-Only Connection"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
