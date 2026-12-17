import React, { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../contracts/api";
import type { CloudVaultInfo } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";

function readInitialPairCode(): string {
  if (typeof window === "undefined") return "";
  const hashQuery = window.location.hash.split("?")[1] ?? "";
  const fromHash = new URLSearchParams(hashQuery).get("code");
  if (fromHash) return fromHash;
  return new URLSearchParams(window.location.search).get("code") ?? "";
}

export const VaultPage: React.FC = () => {
  const { currentUser, pushToast } = useApp();
  const isAdmin = currentUser?.role === "admin";

  const [code, setCode] = useState(() => readInitialPairCode());
  const [deviceName, setDeviceName] = useState("");
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [vaults, setVaults] = useState<CloudVaultInfo[]>([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadVaults = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getVaults();
      setVaults(res.vaults);
      setConnected(res.connected);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to load vaults");
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadVaults();
  }, [loadVaults]);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairError(null);
    if (!code.trim()) {
      setPairError("Enter the XXXX-XXXX pairing code displayed by hearth-vault.");
      return;
    }
    setPairing(true);
    try {
      const res = await api.confirmVaultPair({
        code: code.trim(),
        device_name: deviceName.trim() || undefined,
      });
      pushToast(`Paired vault "${res.vault.device_name}"`);
      setCode("");
      setDeviceName("");
      await loadVaults();
    } catch (err) {
      setPairError(err instanceof ApiError ? err.message : "Could not confirm pairing code.");
    } finally {
      setPairing(false);
    }
  };

  const handleRevoke = async (vaultId: string) => {
    try {
      await api.revokeVault(vaultId);
      pushToast("Vault revoked and disconnected");
      await loadVaults();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to revoke vault");
    }
  };

  const activePrimary = vaults.find((v) => v.is_primary && !v.revoked_at);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card" style={{ padding: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <h2 className="card-title">Primary Privacy Vault</h2>
          <span className={`badge ${connected ? "badge-local" : ""}`}>
            <Icon name="shield" size={11} />
            {connected ? "Online" : activePrimary ? "Offline" : "Not Paired"}
          </span>
        </div>
        {loading ? (
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>Checking vault status...</div>
        ) : activePrimary ? (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{activePrimary.device_name}</div>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                OS: {activePrimary.os}
                {activePrimary.app_version ? ` · v${activePrimary.app_version}` : ""}
                {activePrimary.last_seen_at
                  ? ` · Last seen ${new Date(activePrimary.last_seen_at).toLocaleString()}`
                  : ""}
              </div>
            </div>
            {isAdmin && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void handleRevoke(activePrimary.id)}
              >
                Revoke Vault
              </button>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6 }}>
            No Privacy Vault is paired yet. Install <code>hearth-vault</code> on your Mac or
            Windows computer and run:
            <pre
              style={{
                background: "var(--surface-2)",
                padding: 12,
                borderRadius: 8,
                fontSize: 12,
                overflowX: "auto",
                marginTop: 8,
              }}
            >{`hearth-vault pair --server https://hearthmoney.app\nhearth-vault run --headless`}</pre>
          </div>
        )}
      </div>

      {isAdmin && (
        <div className="card" style={{ padding: 20 }}>
          <h2 className="card-title" style={{ marginBottom: 10 }}>
            Pair a Vault Device
          </h2>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 0 }}>
            Enter the 8-character code displayed by <code>hearth-vault pair</code>. Pairing a new
            vault automatically replaces any previous primary vault for this household.
          </p>
          {pairError && (
            <div className="auth-alert" role="alert" style={{ marginBottom: 12 }}>
              {pairError}
            </div>
          )}
          <form
            onSubmit={(e) => void handleConfirm(e)}
            style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 4, width: 180 }}>
              <span className="section-label">Pairing Code</span>
              <input
                type="text"
                className="input mono"
                placeholder="ABCD-2345"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                required
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 220px" }}>
              <span className="section-label">Device Name (optional)</span>
              <input
                type="text"
                className="input"
                placeholder="Home Mac Mini"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={pairing}>
              {pairing ? "Pairing..." : "Confirm & Pair Vault"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
