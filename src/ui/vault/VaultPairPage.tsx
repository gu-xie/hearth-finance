import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../contracts/api";
import type { CloudVaultInfo } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";

const RELEASES_URL = "https://github.com/gu-xie/hearth-money/releases/latest";

type VaultPlatform = "macos" | "windows";

function detectPlatform(): VaultPlatform {
  if (typeof navigator === "undefined") return "macos";
  return /windows|win32|win64/i.test(navigator.userAgent) ? "windows" : "macos";
}

function readInitialPairCode(): string {
  if (typeof window === "undefined") return "";
  const hashQuery = window.location.hash.split("?")[1] ?? "";
  const fromHash = new URLSearchParams(hashQuery).get("code");
  if (fromHash) return fromHash;
  return new URLSearchParams(window.location.search).get("code") ?? "";
}

export const VaultPage: React.FC = () => {
  const { currentUser, pushToast, setRoute, triggerRefresh } = useApp();
  const isAdmin = currentUser?.role === "admin";

  const initialCodeRef = useRef<string>(readInitialPairCode());
  const [platform, setPlatform] = useState<VaultPlatform>(() => detectPlatform());
  const [code, setCode] = useState(() => initialCodeRef.current);
  const [deviceName, setDeviceName] = useState("");
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [vaults, setVaults] = useState<CloudVaultInfo[]>([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const wasConnectedRef = useRef(false);

  const loadVaults = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await api.getVaults();
        setVaults(res.vaults);
        setConnected(res.connected);
        if (res.connected && !wasConnectedRef.current) {
          wasConnectedRef.current = true;
          if (silent) {
            triggerRefresh();
            pushToast("Privacy Vault is online and connected");
          }
        } else if (!res.connected) {
          wasConnectedRef.current = false;
        }
      } catch (err) {
        if (!silent) {
          pushToast(err instanceof Error ? err.message : "Failed to load vaults");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [pushToast, triggerRefresh],
  );

  useEffect(() => {
    void loadVaults(false);
  }, [loadVaults]);

  const activePrimary = vaults.find((v) => v.is_primary && !v.revoked_at);

  // Poll gently while a paired vault is waiting to come online.
  useEffect(() => {
    if (loading || !activePrimary || connected) return;
    const id = window.setInterval(() => {
      void loadVaults(true);
    }, 4000);
    return () => window.clearInterval(id);
  }, [loading, activePrimary, connected, loadVaults]);

  const handleCheckConnection = async () => {
    setChecking(true);
    try {
      await loadVaults(true);
    } finally {
      setChecking(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(id);
      window.setTimeout(() => setCopiedCmd((curr) => (curr === id ? null : curr)), 2000);
    } catch {
      pushToast("Could not copy to clipboard");
    }
  };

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
      initialCodeRef.current = "";
      await loadVaults(false);
      triggerRefresh();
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
      await loadVaults(false);
      triggerRefresh();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to revoke vault");
    }
  };

  const serverOrigin =
    typeof window !== "undefined" && window.location.origin.startsWith("http")
      ? window.location.origin
      : "https://hearthmoney.app";
  const pairCommand = `hearth-vault pair --server ${serverOrigin}`;
  const runCommand = "hearth-vault run --auto-update";

  const hasPrefilledCode = Boolean(initialCodeRef.current || code.trim());

  const provisioningWizard = (
    <div className="vault-wizard">
      <div className="vault-wizard-header">
        <div>
          <h2 className="card-title">Provision &amp; Pair Your Privacy Vault</h2>
          <p className="vault-wizard-subtitle">
            Hearth Vault runs on your own Mac or Windows computer and stores your SQLCipher-encrypted
            ledger locally. Follow these three steps to connect it.
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Vault computer platform">
          <button
            type="button"
            className={`segmented-btn ${platform === "macos" ? "active" : ""}`}
            aria-pressed={platform === "macos"}
            onClick={() => setPlatform("macos")}
          >
            macOS (Apple Silicon)
          </button>
          <button
            type="button"
            className={`segmented-btn ${platform === "windows" ? "active" : ""}`}
            aria-pressed={platform === "windows"}
            onClick={() => setPlatform("windows")}
          >
            Windows (x64)
          </button>
        </div>
      </div>

      <ol className="vault-steps">
        <li className={`vault-step ${hasPrefilledCode ? "done" : "active"}`}>
          <div className="vault-step-badge">
            {hasPrefilledCode ? <Icon name="check" size={12} /> : "1"}
          </div>
          <div className="vault-step-body">
            <h3>Download &amp; install Hearth Vault</h3>
            {platform === "macos" ? (
              <p>
                Download <code>Hearth-Vault-*-aarch64.dmg</code> from GitHub Releases, drag{" "}
                <strong>Hearth Vault.app</strong> into <strong>Applications</strong>, and open it.
                It lives quietly in your macOS menu bar.
              </p>
            ) : (
              <p>
                Download <code>hearth-vault-*-x86_64-pc-windows-msvc.zip</code> from GitHub Releases
                and extract <code>hearth-vault.exe</code> into a writable folder (for example,{" "}
                <code>%LOCALAPPDATA%\HearthVault</code>).
              </p>
            )}
            <div className="vault-step-actions">
              <a
                className="btn btn-sm"
                href={RELEASES_URL}
                target="_blank"
                rel="noreferrer"
              >
                Download Latest Release
                <Icon name="arrow-up-right" size={12} />
              </a>
            </div>
          </div>
        </li>

        <li className={`vault-step ${hasPrefilledCode ? "done" : ""}`}>
          <div className="vault-step-badge">
            {hasPrefilledCode ? <Icon name="check" size={12} /> : "2"}
          </div>
          <div className="vault-step-body">
            <h3>Start pairing on your computer</h3>
            {platform === "macos" ? (
              <p>
                Click the Hearth icon in your macOS menu bar and choose <strong>Pair Vault…</strong>.
                It copies your 8-character pairing code and opens this page with the code pre-filled.
                We also recommend turning on <strong>Launch at Login</strong>.
              </p>
            ) : (
              <>
                <p>Open PowerShell or Terminal in your Hearth Vault folder and run:</p>
                <div className="vault-cmd">
                  <code>{pairCommand}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleCopy("pair", pairCommand)}
                  >
                    {copiedCmd === "pair" ? "Copied" : "Copy"}
                  </button>
                </div>
                <p className="vault-step-hint">
                  Keep the terminal open while you confirm the code below, then start the agent with{" "}
                  <code>{runCommand}</code>.
                </p>
              </>
            )}
          </div>
        </li>

        <li className={`vault-step ${hasPrefilledCode ? "active" : ""}`}>
          <div className="vault-step-badge">3</div>
          <div className="vault-step-body">
            <h3>Confirm your 8-character pairing code</h3>
            <p>
              Enter the code displayed by Hearth Vault. Pairing a new vault automatically replaces
              any previous primary vault for this household.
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
        </li>
      </ol>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card" style={{ padding: 20 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 10,
            marginBottom: 10,
          }}
        >
          <h2 className="card-title">Primary Privacy Vault</h2>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={`badge ${connected ? "badge-local" : ""}`}>
              <Icon name="shield" size={11} />
              {connected ? "Online" : activePrimary ? "Offline" : "Not Paired"}
            </span>
            {activePrimary && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void handleCheckConnection()}
                disabled={checking}
              >
                <Icon name="refresh" size={12} />
                {checking ? "Checking..." : "Refresh"}
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>Checking vault status...</div>
        ) : activePrimary ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>{activePrimary.device_name}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                  OS: {activePrimary.os}
                  {activePrimary.app_version ? ` · v${activePrimary.app_version}` : ""}
                  {activePrimary.last_seen_at
                    ? ` · Last seen ${new Date(activePrimary.last_seen_at).toLocaleString()}`
                    : ""}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                {connected && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => setRoute("dashboard")}
                  >
                    Continue to Dashboard →
                  </button>
                )}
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
            </div>

            {!connected && (
              <div className="vault-offline-box" role="status">
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
                  Waiting for {activePrimary.device_name} to connect…
                </div>
                <p style={{ margin: "0 0 10px", fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  Make sure Hearth Vault is running on your computer. On macOS, open the menu-bar
                  icon and click <strong>Start Vault</strong>. On Windows, run:
                </p>
                <div className="vault-cmd">
                  <code>{runCommand}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleCopy("run", runCommand)}
                  >
                    {copiedCmd === "run" ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6 }}>
            {isAdmin
              ? "No Privacy Vault is paired yet. Complete the three steps below to provision your encrypted local vault and connect it to this browser."
              : "No Privacy Vault is paired yet. Ask your household admin to install and pair Hearth Vault so everyone in the household can access the ledger."}
          </div>
        )}
      </div>

      {isAdmin &&
        (!activePrimary || hasPrefilledCode ? (
          <div className="card" style={{ padding: 20 }}>
            {provisioningWizard}
          </div>
        ) : (
          <details className="card vault-replace-details">
            <summary>Pair a replacement Privacy Vault device</summary>
            <div style={{ marginTop: 16 }}>{provisioningWizard}</div>
          </details>
        ))}
    </div>
  );
};
