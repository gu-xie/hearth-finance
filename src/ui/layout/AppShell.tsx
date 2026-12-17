import React, { useMemo, useState } from "react";
import type { RouteId } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { HearthEmblem } from "../shared/HearthEmblem";
import { Icon, type IconName } from "../shared/Icon";
import { KeyboardHint } from "../shared/KeyboardHint";

interface NavDef {
  id: RouteId;
  label: string;
  icon: IconName;
  section: "Overview" | "Automation" | "System";
}

const NAV_ITEMS: NavDef[] = [
  { id: "dashboard", label: "Dashboard", icon: "dashboard", section: "Overview" },
  { id: "transactions", label: "Triage & Ledger", icon: "inbox", section: "Overview" },
  { id: "spend-pulse", label: "Spend Pulse", icon: "pulse", section: "Overview" },
  { id: "accounts", label: "Accounts", icon: "accounts", section: "Overview" },
  { id: "rules", label: "Rules & AI", icon: "rules", section: "Automation" },
  { id: "recurring", label: "Recurring", icon: "recurring", section: "Automation" },
  { id: "reports", label: "Reports", icon: "reports", section: "Automation" },
  { id: "import", label: "Import & Monarch", icon: "import", section: "System" },
  { id: "settings", label: "Privacy & Settings", icon: "settings", section: "System" },
];

const ROUTE_TITLES: Record<RouteId, { title: string; subtitle: string; flush?: boolean }> = {
  dashboard: { title: "Dashboard", subtitle: "Household Net Worth, Cash Flow & Connection Health" },
  transactions: { title: "Triage Inbox & Ledger", subtitle: "Keyboard-first review (J/K · V · C · T · S · X · Z)", flush: true },
  "spend-pulse": { title: "Spend Pulse", subtitle: "Consumption & pace-adjusted rolling variance — no manual budgets" },
  accounts: { title: "Accounts & Connections", subtitle: "Shared & Private balances · Read-only feeds" },
  rules: { title: "Rules Engine", subtitle: "Deterministic rules run first with live dry-run preview" },
  reports: { title: "Reports & Trends", subtitle: "Custom household analytics & top merchants" },
  recurring: { title: "Recurring Bills", subtitle: "Predicted schedule & price-hike alerts" },
  import: { title: "Import & Monarch Migration", subtitle: "CSV, OFX/QFX & Monarch Money with deduplication" },
  settings: { title: "Privacy, AI & Household", subtitle: "What Left My Server · Local-Only Mode · Decision Router" },
};

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    route,
    setRoute,
    theme,
    toggleTheme,
    privacyBlur,
    togglePrivacyBlur,
    currentUser,
    demoMode,
    users,
    unreviewedCount,
    switchUser,
    simulateSync,
    simulateFlaky,
    resetDemo,
    logout,
    toasts,
    dismissToast,
    performUndo,
    commandPaletteOpen,
    setCommandPaletteOpen,
    shortcutsOpen,
    setShortcutsOpen,
  } = useApp();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [flaking, setFlaking] = useState(false);

  const meta = ROUTE_TITLES[route];

  const handleSync = async () => {
    setSyncing(true);
    try {
      await simulateSync();
    } finally {
      setSyncing(false);
    }
  };

  const handleFlaky = async () => {
    setFlaking(true);
    try {
      await simulateFlaky();
    } finally {
      setFlaking(false);
    }
  };

  const cmdActions = useMemo(() => {
    const navCmds = NAV_ITEMS.map((item) => ({
      id: `nav-${item.id}`,
      label: `Go to ${item.label}`,
      hint: "View",
      run: () => setRoute(item.id),
    }));
    const utilCmds = [
      {
        id: "act-sync",
        label: "Sync All Bank Connections",
        hint: "Read-only",
        run: () => void handleSync(),
      },
      {
        id: "act-privacy",
        label: privacyBlur ? "Disable Privacy Blur" : "Enable Privacy Blur",
        hint: "P",
        run: () => togglePrivacyBlur(),
      },
      {
        id: "act-theme",
        label: theme === "dark" ? "Switch to Crisp Alabaster Light Theme" : "Switch to Smoked Graphite Dark Theme",
        hint: "L",
        run: () => toggleTheme(),
      },
      {
        id: "act-undo",
        label: "Undo Last Transaction Action",
        hint: "Z",
        run: () => void performUndo(),
      },
      {
        id: "act-shortcuts",
        label: "Show Keyboard Shortcuts HUD",
        hint: "?",
        run: () => setShortcutsOpen(true),
      },
    ];
    const all = [...navCmds, ...utilCmds];
    if (!cmdQuery.trim()) return all;
    const q = cmdQuery.toLowerCase();
    return all.filter((a) => a.label.toLowerCase().includes(q));
  }, [cmdQuery, privacyBlur, theme, setRoute, togglePrivacyBlur, toggleTheme, performUndo, setShortcutsOpen]);

  const sections: Array<NavDef["section"]> = ["Overview", "Automation", "System"];

  return (
    <div className="app-shell">
      {demoMode && (
        <div className="demo-bar" role="region" aria-label="Demo controls">
          <div className="demo-bar-left">
            <span className="demo-pill">Demo Mode</span>
            <span>Self-hosted synthetic household (Alex &amp; Sam · SQLCipher local-first)</span>
          </div>
          <div className="demo-bar-actions">
            {users.map((u) => (
              <button
                key={u.id}
                type="button"
                className={`btn btn-sm ${currentUser?.id === u.id ? "btn-primary" : ""}`}
                onClick={() => void switchUser(u.id)}
              >
                {u.display_name.split(" ")[0]}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleSync()}
              disabled={syncing}
            >
              <Icon name="refresh" size={12} />
              {syncing ? "Syncing..." : "Simulate Sync"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleFlaky()}
              disabled={flaking}
            >
              <Icon name="alert" size={12} />
              {flaking ? "Injecting Fault..." : "Simulate Flaky"}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void resetDemo()}>
              Reset Demo
            </button>
          </div>
        </div>
      )}

      <div className="app-body">
        <div
          className={`drawer-backdrop ${mobileMenuOpen ? "open" : ""}`}
          onClick={() => setMobileMenuOpen(false)}
        />

        <aside className={`sidebar ${mobileMenuOpen ? "open" : ""}`} aria-label="Primary navigation">
          <div className="sidebar-header">
            <div className="brand-lockup">
              <HearthEmblem size={20} />
              <span>Hearth Finance</span>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon mobile-menu-btn"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation"
            >
              <Icon name="x" size={15} />
            </button>
          </div>

          <nav className="sidebar-nav">
            {sections.map((section) => (
              <React.Fragment key={section}>
                <div className="nav-section-label">{section}</div>
                {NAV_ITEMS.filter((i) => i.section === section).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item ${route === item.id ? "active" : ""}`}
                    onClick={() => {
                      setRoute(item.id);
                      setMobileMenuOpen(false);
                    }}
                  >
                    <span className="nav-item-left">
                      <Icon name={item.icon} size={15} />
                      <span>{item.label}</span>
                    </span>
                    {item.id === "transactions" && unreviewedCount > 0 && (
                      <span className="nav-badge tabular-nums">{unreviewedCount}</span>
                    )}
                  </button>
                ))}
              </React.Fragment>
            ))}
          </nav>

          <div className="sidebar-footer">
            <div className="user-chip">
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span className="user-avatar">
                  {currentUser?.display_name?.slice(0, 1) ?? "?"}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500, fontSize: 12, color: "var(--text-primary)" }}>
                    {currentUser?.display_name ?? "Signed In"}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {currentUser?.role === "admin" ? "Household Admin" : "Household Member"}
                  </div>
                </div>
              </div>
              <span className="badge badge-local" style={{ fontSize: 10, padding: "1px 6px" }}>
                Read-Only
              </span>
            </div>
            {!demoMode && currentUser && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ width: "100%", justifyContent: "flex-start" }}
                onClick={() => void logout()}
              >
                <Icon name="lock" size={12} />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </aside>

        <div className="main-column">
          <header className="topbar">
            <div className="topbar-left">
              <button
                type="button"
                className="btn btn-ghost btn-icon mobile-menu-btn"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation"
              >
                <Icon name="menu" size={16} />
              </button>
              <span className="topbar-title">{meta.title}</span>
              <span className="topbar-subtitle">{meta.subtitle}</span>
            </div>

            <div className="topbar-right">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setCmdQuery("");
                  setCommandPaletteOpen(true);
                }}
                aria-label="Open Command Palette"
              >
                <Icon name="search" size={13} />
                <span>Command</span>
                <KeyboardHint keys="⌘K" />
              </button>

              <button
                type="button"
                className={`btn btn-sm ${privacyBlur ? "btn-primary" : ""}`}
                onClick={togglePrivacyBlur}
                aria-pressed={privacyBlur}
                aria-label="Toggle Privacy Blur"
                title="Toggle Privacy Blur (P)"
              >
                <Icon name={privacyBlur ? "eye-off" : "eye"} size={13} />
                <span>{privacyBlur ? "Blurred" : "Blur"}</span>
                <KeyboardHint keys="P" />
              </button>

              <button
                type="button"
                className="btn btn-icon"
                onClick={toggleTheme}
                title="Toggle Light / Dark Theme (L)"
                aria-label="Toggle theme"
              >
                <Icon name={theme === "dark" ? "sun" : "moon"} size={14} />
              </button>

              <button
                type="button"
                className="btn btn-icon"
                onClick={() => setShortcutsOpen(true)}
                title="Keyboard Shortcuts (?)"
                aria-label="Keyboard shortcuts"
              >
                <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>?</span>
              </button>
            </div>
          </header>

          <main className={`page-scroll ${meta.flush ? "flush" : ""}`}>{children}</main>
        </div>
      </div>

      {/* Command Palette (⌘K) */}
      {commandPaletteOpen && (
        <div
          className="overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Command Palette"
          onClick={() => setCommandPaletteOpen(false)}
        >
          <div className="glass-panel" onClick={(e) => e.stopPropagation()}>
            <input
              type="text"
              className="cmd-input"
              placeholder="Jump to view, run sync, toggle blur or theme..."
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
              autoFocus
            />
            <div className="cmd-list">
              {cmdActions.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  className="cmd-item"
                  onClick={() => {
                    act.run();
                    setCommandPaletteOpen(false);
                  }}
                >
                  <span>{act.label}</span>
                  <KeyboardHint keys={act.hint} />
                </button>
              ))}
              {cmdActions.length === 0 && (
                <div style={{ padding: "14px 12px", color: "var(--text-muted)", fontSize: 12 }}>
                  No matching commands.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts HUD (?) */}
      {shortcutsOpen && (
        <div
          className="overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard Shortcuts"
          onClick={() => setShortcutsOpen(false)}
        >
          <div className="glass-panel" style={{ padding: 18 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 14 }}>
              <h2 className="card-title">Keyboard Shortcuts</h2>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setShortcutsOpen(false)}
                aria-label="Close shortcuts"
              >
                <Icon name="x" size={14} />
              </button>
            </div>
            <div className="grid-2" style={{ gap: 10 }}>
              {[
                ["⌘K", "Command Palette"],
                ["/", "Focus Ledger Search"],
                ["J / K", "Next / Previous Row"],
                ["V", "Mark Reviewed"],
                ["C", "Inline Category Picker"],
                ["T", "Add / Toggle Tag"],
                ["S", "Split Transaction"],
                ["X", "Toggle Multi-Select"],
                ["Z", "Undo Last Action"],
                ["P", "Toggle Privacy Blur"],
                ["L", "Toggle Light / Dark"],
                ["?", "Shortcuts HUD"],
              ].map(([keys, desc]) => (
                <div
                  key={keys}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "6px 8px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-hairline)",
                  }}
                >
                  <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>{desc}</span>
                  <KeyboardHint keys={keys} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Toast Stack with Z Undo */}
      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              <span>{t.message}</span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {t.canUndo && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      dismissToast(t.id);
                      void performUndo();
                    }}
                  >
                    <Icon name="undo" size={12} />
                    Undo <KeyboardHint keys="Z" />
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  onClick={() => dismissToast(t.id)}
                  aria-label="Dismiss notification"
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
