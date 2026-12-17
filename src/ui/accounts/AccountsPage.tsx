import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../contracts/api";
import type { Account, Connection, ConnectorKind } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";
import { MoneyCell } from "../shared/MoneyCell";

const LIABILITY_TYPES = new Set(["credit", "loan", "mortgage"]);

export const AccountsPage: React.FC = () => {
  const { refreshTick, triggerRefresh, simulateSync, pushToast } = useApp();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [connectorKind, setConnectorKind] = useState<ConnectorKind>("simplefin");
  const [displayName, setDisplayName] = useState("");
  const [secretToken, setSecretToken] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [accts, conns] = await Promise.all([api.getAccounts(), api.getConnections()]);
      if (!cancelled) {
        setAccounts(accts);
        setConnections(conns);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const assets = useMemo(
    () => accounts.filter((a) => !LIABILITY_TYPES.has(a.account_type)),
    [accounts],
  );
  const liabilities = useMemo(
    () => accounts.filter((a) => LIABILITY_TYPES.has(a.account_type)),
    [accounts],
  );

  const totalAssets = assets.reduce((s, a) => s + a.current_balance_cents, 0);
  const totalLiabilities = liabilities.reduce((s, a) => s + a.current_balance_cents, 0);

  const toggleVisibility = async (acct: Account) => {
    const next = acct.visibility === "shared" ? "private" : "shared";
    await api.updateAccount(acct.id, { visibility: next });
    triggerRefresh();
    pushToast(`${acct.name} is now ${next}`);
  };

  const handleAddConnector = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    await api.addConnection({
      connector_kind: connectorKind,
      display_name: displayName.trim(),
      credentials: secretToken ? { token: secretToken } : undefined,
    });
    setModalOpen(false);
    setDisplayName("");
    setSecretToken("");
    triggerRefresh();
    pushToast(`Added read-only ${connectorKind} connection (credentials stored in encrypted vault)`);
  };

  const renderGroup = (title: string, items: Account[], totalCents: number) => (
    <div className="card" style={{ padding: 0, overflow: "hidden" }}>
      <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
        <h2 className="card-title">{title}</h2>
        <span style={{ fontWeight: 600 }}>
          <MoneyCell cents={totalCents} />
        </span>
      </div>
      <table className="data-table">
        <thead>
          <tr>
            <th>Account</th>
            <th>Institution</th>
            <th>Type</th>
            <th>Visibility</th>
            <th className="num">Balance</th>
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.id}>
              <td>
                <div style={{ fontWeight: 500 }}>{a.name}</div>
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
                <MoneyCell cents={a.current_balance_cents} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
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
            <button type="button" className="btn btn-sm" onClick={() => void simulateSync()}>
              <Icon name="refresh" size={12} /> Sync All
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setModalOpen(true)}>
              <Icon name="plus" size={12} /> Add Connection
            </button>
          </div>
        </div>

        <div className="grid-3">
          {connections.map((c) => (
            <div
              key={c.id}
              style={{
                padding: 12,
                borderRadius: "var(--radius-md)",
                background: "var(--bg-canvas)",
                border: "1px solid var(--border-hairline)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 12 }}>
                  <span className={`status-dot ${c.status}`} />
                  {c.display_name}
                </span>
                <span className="badge chip-shared" style={{ textTransform: "uppercase", fontSize: 10 }}>
                  {c.connector_kind}
                </span>
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
                {c.last_error ? c.last_error : `Last synced ${c.last_sync_at ?? "never"}`}
              </div>
            </div>
          ))}
        </div>
      </div>

      {renderGroup("Assets", assets, totalAssets)}
      {renderGroup("Liabilities", liabilities, totalLiabilities)}

      {/* Connector Setup Modal */}
      {modalOpen && (
        <div
          className="overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Add Bank Connection"
          onClick={() => setModalOpen(false)}
        >
          <div className="glass-panel" style={{ padding: 18 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <h2 className="card-title">Add Read-Only Bank Connection</h2>
              <button type="button" className="btn btn-ghost btn-icon" onClick={() => setModalOpen(false)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <form onSubmit={handleAddConnector} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Connector Type</span>
                <select
                  className="select"
                  value={connectorKind}
                  onChange={(e) => setConnectorKind(e.target.value as ConnectorKind)}
                >
                  <option value="simplefin">SimpleFIN Bridge (Setup Token)</option>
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

              {connectorKind !== "manual" && (
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="section-label">Setup Token / Enrollment Secret (Encrypted at rest)</span>
                  <input
                    type="password"
                    className="input mono"
                    placeholder="Stored only in SQLCipher envelope vault"
                    value={secretToken}
                    onChange={(e) => setSecretToken(e.target.value)}
                  />
                </label>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                <button type="button" className="btn" onClick={() => setModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Read-Only Connection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
