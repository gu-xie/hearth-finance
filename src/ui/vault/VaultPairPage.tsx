import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../contracts/api";
import type { CloudVaultInfo } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { clearPendingPairCode, readPendingPairCode } from "../../utils/pairing";
import { Icon } from "../shared/Icon";

const RELEASES_URL = "https://github.com/gu-xie/hearth-money/releases/latest";

type VaultPlatform = "macos" | "windows";

function detectPlatform(): VaultPlatform {
  if (typeof navigator === "undefined") return "macos";
  return /windows|win32|win64/i.test(navigator.userAgent) ? "windows" : "macos";
}

export const VaultPage: React.FC = () => {
  const {
    currentUser,
    pushToast,
    setRoute,
    triggerRefresh,
    vaultConnectionPhase,
    connectingVaultName,
    beginVaultConnectionWatch,
  } = useApp();
  const isAdmin = currentUser?.role === "admin";

  const initialCodeRef = useRef<string>(readPendingPairCode());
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

  const loadVaults = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await api.getVaults();
        setVaults(res.vaults);
        setConnected(res.connected);
      } catch (err) {
        if (!silent) {
          pushToast(err instanceof Error ? err.message : "Failed to load vaults");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [pushToast],
  );

  useEffect(() => {
    void loadVaults(false);
  }, [loadVaults]);

  // Refresh local vault card whenever the global AppContext poller reports online/offline.
  useEffect(() => {
    if (vaultConnectionPhase === "online" || vaultConnectionPhase === "offline") {
      void loadVaults(true);
    }
  }, [vaultConnectionPhase, loadVaults]);

  const activePrimary = vaults.find((v) => v.is_primary && !v.revoked_at);
  const isConnecting = vaultConnectionPhase === "connecting" && !connected;

  const handleCheckConnection = async () => {
    setChecking(true);
    try {
      await loadVaults(true);
      if (activePrimary && !connected) {
        beginVaultConnectionWatch(activePrimary.device_name);
      }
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
      clearPendingPairCode();
      initialCodeRef.current = "";
      if (typeof window !== "undefined" && window.location.hash.includes("code=")) {
        window.location.hash = "#/vault";
      }
      setCode("");
      setDeviceName("");
      await loadVaults(true);
      // Hand off to AppContext's global background poller so connecting finishes
      // even if the user clicks out to Dashboard or another view.
      beginVaultConnectionWatch(res.vault.device_name);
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

  const hasIncomingCode = Boolean(initialCodeRef.current);

  const pairForm = (
    <>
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
          {pairing ? "Confirming..." : "Confirm & Pair Vault"}
        </button>
      </form>
    </>
  );

  const provisioningWizard = (
    <div className="vault-wizard">
      <div className="vault-wizard-header">
        <div>
          <h2 className="card-title">Provision &amp; Pair Your Privacy Vault</h2>
          <p className="vault-wizard-subtitle">
            Hearth Vault runs on your own Mac or Windows computer and stores your SQLCipher-encrypted
            ledger locally. Launch it once and it opens this pairing screen automatically.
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
        <li className="vault-step active">
          <div className="vault-step-badge">1</div>
          <div className="vault-step-body">
            <h3>Download &amp; open Hearth Vault</h3>
            {platform === "macos" ? (
              <p>
                Download <code>Hearth-Vault-*-aarch64.dmg</code>, drag{" "}
                <strong>Hearth Vault.app</strong> to <strong>Applications</strong>, and open it.
                On first launch it automatically opens your browser with a one-time pairing code.
              </p>
            ) : (
              <p>
                Download <code>hearth-vault-*-x86_64-pc-windows-msvc.zip</code>, extract it to a
                writable folder (e.g. <code>%LOCALAPPDATA%\HearthVault</code>), and open{" "}
                <code>hearth-vault.exe</code>. It opens your browser automatically to pair.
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

        <li className="vault-step">
          <div className="vault-step-badge">2</div>
          <div className="vault-step-body">
            <h3>Need to trigger pairing manually?</h3>
            {platform === "macos" ? (
              <p>
                Click the Hearth icon in your macOS menu bar and choose <strong>Pair Vault…</strong>.
                We also recommend turning on <strong>Launch at Login</strong> so your vault stays
                connected.
              </p>
            ) : (
              <>
                <p>Or run from PowerShell / Terminal:</p>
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
                  Then run <code>{runCommand}</code> to keep your vault connected and up to date.
                </p>
              </>
            )}
          </div>
        </li>

        <li className="vault-step">
          <div className="vault-step-badge">3</div>
          <div className="vault-step-body">
            <h3>Confirm your 8-character pairing code</h3>
            <p>
              Enter the code displayed by Hearth Vault. Pairing a new vault automatically replaces
              any previous primary vault for this household.
            </p>
            {pairForm}
          </div>
        </li>
      </ol>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Instant Pairing Confirmation Card when launched directly from Hearth Vault */}
      {isAdmin && hasIncomingCode && (
        <div className="card onboarding-hero" data-testid="instant-pair-card">
          <span className="badge badge-local" style={{ marginBottom: 8 }}>
            <Icon name="shield" size={11} /> Pairing code detected
          </span>
          <h2 className="card-title" style={{ fontSize: 18, marginTop: 4, marginBottom: 6 }}>
            Confirm pairing for your computer
          </h2>
          <p style={{ margin: "0 0 14px", fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55 }}>
            Hearth Vault opened this page with your one-time code pre-filled. Confirm below to link
            your local encrypted vault — we’ll finish establishing the connection in the background.
          </p>
          {pairForm}
        </div>
      )}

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
              {connected
                ? "Online"
                : isConnecting
                  ? "Connecting…"
                  : activePrimary
                    ? "Offline"
                    : "Not Paired"}
            </span>
            {activePrimary && !isConnecting && (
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

            {isConnecting ? (
              <div className="vault-connecting-box" role="status" data-testid="vault-connecting-box">
                <div style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 600, fontSize: 13 }}>
                  <span className="vault-pulse-dot" aria-hidden="true" />
                  <span>
                    Establishing secure tunnel with {connectingVaultName ?? activePrimary.device_name}…
                  </span>
                </div>
                <p style={{ margin: "6px 0 0", fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  Pairing code confirmed. Hearth Vault is connecting automatically (usually 1–3
                  seconds). You can stay here or navigate anywhere — we’ll finish connecting in the
                  background.
                </p>
              </div>
            ) : !connected ? (
              <div className="vault-offline-box" role="status">
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
                  {activePrimary.device_name} is offline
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
            ) : null}
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "var(--text-muted)", lineHeight: 1.6 }}>
            {isAdmin
              ? "No Privacy Vault is paired yet. Download and open Hearth Vault below — it launches your browser directly to confirm pairing."
              : "No Privacy Vault is paired yet. Ask your household admin to install and pair Hearth Vault so everyone in the household can access the ledger."}
          </div>
        )}
      </div>

      {isAdmin &&
        !hasIncomingCode &&
        (!activePrimary ? (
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
