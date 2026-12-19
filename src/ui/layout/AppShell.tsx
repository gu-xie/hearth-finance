import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../contracts/api";
import type { Account, RouteId } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { AskHearthModal } from "../shared/AskHearthModal";
import { AccountTypeTile } from "../shared/BoardPrimitives";
import { HearthEmblem } from "../shared/HearthEmblem";
import { Icon, type IconName } from "../shared/Icon";
import { KeyboardHint } from "../shared/KeyboardHint";
import { NewTransactionModal } from "../shared/NewTransactionModal";

interface NavDef {
  id: RouteId;
  label: string;
  icon: IconName;
  section: "Overview" | "Automation" | "System";
}

interface CommandItem {
  id: string;
  group: "Views" | "Quick Actions" | "Accounts";
  label: string;
  sublabel?: string;
  icon: IconName;
  hint: string;
  run: () => void;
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
  { id: "settings", label: "Settings", icon: "settings", section: "System" },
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
  settings: { title: "Settings", subtitle: "Privacy, AI, Vault & Household" },
  vault: { title: "Settings", subtitle: "Privacy, AI, Vault & Household" },
  admin: { title: "Superadmin Console", subtitle: "Invite-only allowlist, waitlist approvals & household trials" },
};

const CMD_GROUPS: Array<CommandItem["group"]> = ["Views", "Quick Actions", "Accounts"];

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    route,
    setRoute,
    theme,
    themePreference,
    setThemePreference,
    toggleTheme,
    privacyBlur,
    togglePrivacyBlur,
    currentUser,
    edition,
    entitlement,
    demoMode,
    interactiveDemo,
    exitInteractiveDemo,
    users,
    unreviewedCount,
    switchUser,
    simulateSync,
    simulateFlaky,
    resetDemo,
    sandboxStatus,
    sandboxBusy,
    loadSampleData,
    clearSampleData,
    navigateToTransactions,
    setNewTxModalOpen,
    openManualAccountModal,
    openConnectionModal,
    logout,
    toasts,
    dismissToast,
    performUndo,
    commandPaletteOpen,
    setCommandPaletteOpen,
    shortcutsOpen,
    setShortcutsOpen,
    vaultOverview,
    vaultConnectionPhase,
    vaultUpdateProgress,
    triggerVaultUpdate,
  } = useApp();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("hearth_sidebar_collapsed") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("hearth_sidebar_collapsed", sidebarCollapsed ? "1" : "0");
    } catch {
      // ignore storage errors in private browsing
    }
  }, [sidebarCollapsed]);
  const toggleSidebarCollapsed = () => setSidebarCollapsed((prev) => !prev);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdActiveIndex, setCmdActiveIndex] = useState(0);
  const [paletteAccounts, setPaletteAccounts] = useState<Account[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [flaking, setFlaking] = useState(false);
  const [askHearthOpen, setAskHearthOpen] = useState(false);
  const [dismissedVaultVersion, setDismissedVaultVersion] = useState<string | null>(null);

  const primaryVault = useMemo(
    () => vaultOverview?.vaults.find((v) => v.is_primary && !v.revoked_at) ?? null,
    [vaultOverview],
  );
  const latestVaultRelease = vaultOverview?.latest_release ?? null;
  const showOutdatedVaultBanner =
    edition === "saas" &&
    !demoMode &&
    route !== "vault" &&
    route !== "settings" &&
    Boolean(primaryVault?.is_outdated) &&
    Boolean(latestVaultRelease) &&
    dismissedVaultVersion !== latestVaultRelease?.version;
  const isUpdatingVault =
    vaultUpdateProgress.phase === "requesting" || vaultUpdateProgress.phase === "updating";

  const cmdItemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const visibleNavItems = useMemo(() => {
    const items = [...NAV_ITEMS];
    if (currentUser?.platform_role === "superadmin") {
      items.push({ id: "admin", label: "Admin Console", icon: "shield", section: "System" });
    }
    return items;
  }, [currentUser?.platform_role]);

  const meta = ROUTE_TITLES[route];

  useEffect(() => {
    if (!commandPaletteOpen) return;
    setCmdQuery("");
    setCmdActiveIndex(0);
    let cancelled = false;
    api
      .getAccounts()
      .then((accts) => {
        if (!cancelled) setPaletteAccounts(accts.filter((a) => !a.is_hidden));
      })
      .catch(() => {
        if (!cancelled) setPaletteAccounts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [commandPaletteOpen]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      await simulateSync();
    } finally {
      setSyncing(false);
    }
  }, [simulateSync]);

  const handleFlaky = async () => {
    setFlaking(true);
    try {
      await simulateFlaky();
    } finally {
      setFlaking(false);
    }
  };

  const cmdActions = useMemo<CommandItem[]>(() => {
    const navCmds: CommandItem[] = NAV_ITEMS.map((item) => ({
      id: `nav-${item.id}`,
      group: "Views",
      label: `Go to ${item.label}`,
      icon: item.icon,
      hint: "View",
      run: () => setRoute(item.id),
    }));

    const quickCmds: CommandItem[] = [
      {
        id: "act-ask-hearth",
        group: "Quick Actions",
        label: "Ask Hearth AI",
        sublabel: "Ask questions about your spending & ledger",
        icon: "sparkles",
        hint: "AI",
        run: () => setAskHearthOpen(true),
      },
      {
        id: "act-new-tx",
        group: "Quick Actions",
        label: "New Transaction",
        sublabel: "Log manual outflow or inflow",
        icon: "plus",
        hint: "N",
        run: () => setNewTxModalOpen(true),
      },
      {
        id: "act-add-account",
        group: "Quick Actions",
        label: "Add Manual Account",
        sublabel: "Cash, investment, property, or loan",
        icon: "accounts",
        hint: "Account",
        run: () => openManualAccountModal(),
      },
      {
        id: "act-sync",
        group: "Quick Actions",
        label: "Sync All Connections",
        sublabel: "Read-only bank refresh",
        icon: "refresh",
        hint: "Sync",
        run: () => void handleSync(),
      },
      ...(!demoMode && currentUser?.role === "admin"
        ? [
            sandboxStatus?.has_sample_data
              ? {
                  id: "act-clear-sample",
                  group: "Quick Actions" as const,
                  label: "Clear Sample Data",
                  sublabel: "Remove reversible sandbox records",
                  icon: "trash" as const,
                  hint: "Sandbox",
                  run: () => void clearSampleData(),
                }
              : {
                  id: "act-load-sample",
                  group: "Quick Actions" as const,
                  label: "Load 12-Month Sample Data",
                  sublabel: "Populate reversible household dataset",
                  icon: "database" as const,
                  hint: "Sandbox",
                  run: () => void loadSampleData(),
                },
          ]
        : []),
      {
        id: "act-privacy",
        group: "Quick Actions",
        label: privacyBlur ? "Disable Privacy Blur" : "Toggle Privacy Blur",
        icon: privacyBlur ? "eye" : "eye-off",
        hint: "P",
        run: () => togglePrivacyBlur(),
      },
      {
        id: "act-theme",
        group: "Quick Actions",
        label: theme === "dark" ? "Toggle Theme (Light)" : "Toggle Theme (Dark)",
        sublabel: themePreference === "system" ? `Following system (${theme})` : undefined,
        icon: theme === "dark" ? "sun" : "moon",
        hint: "L",
        run: () => toggleTheme(),
      },
      ...(themePreference !== "system"
        ? [
            {
              id: "act-theme-system",
              group: "Quick Actions" as const,
              label: "Use System Theme",
              icon: "settings" as IconName,
              hint: "Auto",
              run: () => setThemePreference("system"),
            },
          ]
        : []),
      {
        id: "act-undo",
        group: "Quick Actions",
        label: "Undo Last Action",
        icon: "undo",
        hint: "Z",
        run: () => void performUndo(),
      },
      {
        id: "act-shortcuts",
        group: "Quick Actions",
        label: "Keyboard Shortcuts",
        icon: "command",
        hint: "?",
        run: () => setShortcutsOpen(true),
      },
    ];

    const acctCmds: CommandItem[] = paletteAccounts.map((a) => {
      const q = a.name.includes(" ") ? `account:"${a.name}"` : `account:${a.name}`;
      return {
        id: `acct-${a.id}`,
        group: "Accounts",
        label: a.name,
        sublabel: `${a.institution_name} · ${a.account_type}`,
        icon: "accounts",
        hint: "Ledger",
        run: () => navigateToTransactions(q, "all"),
      };
    });

    const all = [...navCmds, ...quickCmds, ...acctCmds];
    if (!cmdQuery.trim()) return all;
    const q = cmdQuery.trim().toLowerCase();
    return all.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.sublabel?.toLowerCase().includes(q) ?? false) ||
        a.group.toLowerCase().includes(q),
    );
  }, [
    cmdQuery,
    privacyBlur,
    theme,
    themePreference,
    setThemePreference,
    demoMode,
    currentUser?.role,
    sandboxStatus?.has_sample_data,
    paletteAccounts,
    setRoute,
    setNewTxModalOpen,
    openManualAccountModal,
    handleSync,
    clearSampleData,
    loadSampleData,
    togglePrivacyBlur,
    toggleTheme,
    performUndo,
    setShortcutsOpen,
    navigateToTransactions,
  ]);

  useEffect(() => {
    setCmdActiveIndex(0);
  }, [cmdQuery]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const el = cmdItemRefs.current.get(cmdActiveIndex);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [cmdActiveIndex, commandPaletteOpen]);

  const executeCommand = (item: CommandItem) => {
    setCommandPaletteOpen(false);
    item.run();
  };

  const handleCmdKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (cmdActions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCmdActiveIndex((idx) => (idx + 1) % cmdActions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCmdActiveIndex((idx) => (idx - 1 + cmdActions.length) % cmdActions.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = cmdActions[cmdActiveIndex];
      if (target) executeCommand(target);
    }
  };

  const vaultPillState = useMemo(() => {
    if (edition !== "saas" || demoMode) return null;
    if (isUpdatingVault) {
      return { label: "Updating Vault…", dot: "connecting" as const };
    }
    if (vaultConnectionPhase === "connecting") {
      return { label: "Connecting Vault…", dot: "connecting" as const };
    }
    if (!vaultOverview) {
      return { label: "Privacy Vault", dot: "neutral" as const };
    }
    if (vaultOverview.connected) {
      if (primaryVault?.is_outdated) {
        return { label: "Vault Update", dot: "connecting" as const };
      }
      return { label: "Vault Live", dot: "connected" as const };
    }
    if (vaultOverview.vaults.some((v) => !v.revoked_at)) {
      return { label: "Vault Offline", dot: "offline" as const };
    }
    return { label: "Link Vault", dot: "neutral" as const };
  }, [edition, demoMode, isUpdatingVault, vaultConnectionPhase, vaultOverview, primaryVault]);

  const breadcrumbSection = useMemo(() => {
    if (route === "vault") return "System";
    const found = visibleNavItems.find((item) => item.id === route);
    return found?.section ?? "Finance";
  }, [route, visibleNavItems]);

  const sections: Array<NavDef["section"]> = ["Overview", "Automation", "System"];

  // Build flat index map for grouped command palette rendering
  const groupedCmds = useMemo(() => {
    const out: Array<{ group: CommandItem["group"]; items: Array<{ item: CommandItem; flatIndex: number }> }> = [];
    let flatIndex = 0;
    for (const grp of CMD_GROUPS) {
      const items = cmdActions
        .filter((a) => a.group === grp)
        .map((item) => ({ item, flatIndex: flatIndex++ }));
      if (items.length > 0) {
        out.push({ group: grp, items });
      }
    }
    return out;
  }, [cmdActions]);

  return (
    <div className="app-shell">
      {demoMode && (
        <div className="demo-bar" role="region" aria-label="Demo controls">
          <div className="demo-bar-left">
            <span className="demo-pill">Demo Mode</span>
            <span className="demo-bar-subtitle">
              Self-hosted synthetic household (Alex &amp; Sam · SQLCipher local-first)
            </span>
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
            {interactiveDemo && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="exit-interactive-demo-btn"
                onClick={exitInteractiveDemo}
              >
                Exit Demo
              </button>
            )}
          </div>
        </div>
      )}

      <div className="app-body">
        <div
          className={`drawer-backdrop ${mobileMenuOpen ? "open" : ""}`}
          onClick={() => setMobileMenuOpen(false)}
        />

        <aside
          className={`sidebar ${mobileMenuOpen ? "open" : ""} ${sidebarCollapsed ? "collapsed" : ""}`}
          aria-label="Primary navigation"
        >
          <div className="sidebar-header">
            <div className="brand-lockup">
              <HearthEmblem size={20} />
              <span>Hearth Money</span>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon sidebar-collapse-btn"
              onClick={toggleSidebarCollapsed}
              aria-expanded={!sidebarCollapsed}
              aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              <Icon name="sidebar-collapse" size={15} />
            </button>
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
                {visibleNavItems.filter((i) => i.section === section).map((item) => {
                  const isActive = route === item.id || (item.id === "settings" && route === "vault");
                  return (
                    <React.Fragment key={item.id}>
                      <button
                        type="button"
                        aria-current={isActive ? "page" : undefined}
                        aria-label={sidebarCollapsed ? item.label : undefined}
                        className={`nav-item ${isActive ? "active" : ""}`}
                        title={sidebarCollapsed ? item.label : undefined}
                        onClick={() => {
                          setRoute(item.id);
                          setMobileMenuOpen(false);
                        }}
                      >
                        <span className="nav-item-left">
                          <Icon name={item.icon} size={16} />
                          <span className="nav-item-label">{item.label}</span>
                        </span>
                        {item.id === "transactions" && unreviewedCount > 0 && (
                          <span className="nav-badge badge-attention tabular-nums">{unreviewedCount}</span>
                        )}
                      </button>

                      {item.id === "transactions" && (
                        <div className="nav-tree" role="group" aria-label="Transaction views">
                          <button
                            type="button"
                            className="nav-subitem"
                            onClick={() => {
                              navigateToTransactions("", "triage");
                              setMobileMenuOpen(false);
                            }}
                          >
                            <span>Triage Inbox</span>
                            {unreviewedCount > 0 && (
                              <span className="nav-subitem-count tabular-nums">{unreviewedCount}</span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="nav-subitem"
                            onClick={() => {
                              navigateToTransactions("", "all");
                              setMobileMenuOpen(false);
                            }}
                          >
                            <span>All Transactions</span>
                          </button>
                        </div>
                      )}

                      {item.id === "accounts" && (
                        <div className="nav-acct-quick" role="group" aria-label="Account categories">
                          <button
                            type="button"
                            className="nav-acct-row"
                            title="View checking and credit card accounts"
                            onClick={() => {
                              setRoute("accounts");
                              setMobileMenuOpen(false);
                            }}
                          >
                            <span className="nav-acct-row-left">
                              <AccountTypeTile accountType="checking" size="sm" />
                              <span>Cards &amp; Bank</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="nav-acct-row"
                            title="View savings accounts"
                            onClick={() => {
                              setRoute("accounts");
                              setMobileMenuOpen(false);
                            }}
                          >
                            <span className="nav-acct-row-left">
                              <AccountTypeTile accountType="savings" size="sm" />
                              <span>Savings</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="nav-acct-row"
                            title="View investment accounts"
                            onClick={() => {
                              setRoute("accounts");
                              setMobileMenuOpen(false);
                            }}
                          >
                            <span className="nav-acct-row-left">
                              <AccountTypeTile accountType="investment" size="sm" />
                              <span>Investments</span>
                            </span>
                          </button>
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}
              </React.Fragment>
            ))}
          </nav>

          <div className="sidebar-footer">
            {edition === "saas" &&
              entitlement &&
              entitlement.is_writable &&
              entitlement.status === "trialing" &&
              entitlement.days_remaining !== null && (
                <div
                  className="sidebar-trial-pill"
                  role="status"
                  data-testid="trial-countdown-banner"
                >
                  <span className="sidebar-trial-label">
                    Beta Trial · {entitlement.days_remaining}{" "}
                    {entitlement.days_remaining === 1 ? "day" : "days"} left
                  </span>
                </div>
              )}

            {!demoMode && sandboxStatus?.has_sample_data && (
              <div className="sidebar-sample-pill" role="status">
                <span className="sidebar-sample-label">
                  <span className="sidebar-sample-dot" aria-hidden="true" />
                  Sample Data
                </span>
                {currentUser?.role === "admin" && (
                  <button
                    type="button"
                    className="sidebar-sample-clear"
                    onClick={() => void clearSampleData()}
                    disabled={sandboxBusy}
                  >
                    {sandboxBusy ? "Clearing…" : "Clear"}
                  </button>
                )}
              </div>
            )}

            <div className="sidebar-prefs-bar" role="group" aria-label="Workspace preferences">
              <button
                type="button"
                className={`btn btn-icon btn-ghost sidebar-pref-btn ${privacyBlur ? "active" : ""}`}
                onClick={togglePrivacyBlur}
                aria-pressed={privacyBlur}
                aria-label="Toggle Privacy Blur"
                title="Toggle Privacy Blur (P)"
              >
                <Icon name={privacyBlur ? "eye-off" : "eye"} size={14} />
              </button>

              <button
                type="button"
                className="btn btn-icon btn-ghost sidebar-pref-btn"
                onClick={toggleTheme}
                title={
                  themePreference === "system"
                    ? `Theme: System (${theme}) — click to switch (L)`
                    : "Toggle Light / Dark Theme (L)"
                }
                aria-label="Toggle theme"
              >
                <Icon name={theme === "dark" ? "sun" : "moon"} size={14} />
              </button>

              <button
                type="button"
                className="btn btn-icon btn-ghost sidebar-pref-btn"
                onClick={() => setShortcutsOpen(true)}
                title="Keyboard Shortcuts (?)"
                aria-label="Keyboard shortcuts"
              >
                <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>?</span>
              </button>
            </div>

            <div className="sidebar-account">
              <div className="user-chip-identity">
                <span className="user-avatar" aria-hidden="true">
                  {currentUser?.display_name?.slice(0, 1).toUpperCase() ?? "?"}
                </span>
                <div className="user-meta">
                  <div className="user-name" title={currentUser?.display_name ?? "Signed In"}>
                    {currentUser?.display_name ?? "Signed In"}
                  </div>
                  <div className="user-role">
                    {currentUser?.role === "admin" ? "Admin" : "Member"}
                  </div>
                </div>
              </div>
              {!demoMode && currentUser && (
                <button
                  type="button"
                  className="btn btn-icon btn-ghost sidebar-signout-btn"
                  onClick={() => void logout()}
                  aria-label="Sign Out"
                  title="Sign Out"
                >
                  <Icon name="log-out" size={14} />
                </button>
              )}
            </div>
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
              <div className="topbar-breadcrumb">
                <span className="topbar-breadcrumb-root">{breadcrumbSection}</span>
                <span className="topbar-breadcrumb-sep" aria-hidden="true">›</span>
                <span className="topbar-title" title={meta.subtitle}>{meta.title}</span>
              </div>
            </div>

            <div className="topbar-center">
              <button
                type="button"
                className="topbar-search-pill"
                onClick={() => setCommandPaletteOpen(true)}
                aria-label="Open Command Palette"
              >
                <span className="topbar-search-pill-left">
                  <Icon name="search" size={14} />
                  <span>Search or jump to…</span>
                </span>
                <KeyboardHint keys="⌘K" />
              </button>
            </div>

            <div className="topbar-right">
              <button
                type="button"
                className="btn btn-sm btn-icon topbar-mobile-search-btn"
                onClick={() => setCommandPaletteOpen(true)}
                aria-label="Search or jump to"
                title="Search or jump to (⌘K)"
              >
                <Icon name="search" size={14} />
              </button>

              {vaultPillState && (
                <button
                  type="button"
                  className="topbar-vault-pill"
                  onClick={() => setRoute("vault")}
                  title="Privacy Vault connection status"
                >
                  <span className={`topbar-vault-dot ${vaultPillState.dot}`} aria-hidden="true" />
                  <span>{vaultPillState.label}</span>
                </button>
              )}

              <button
                type="button"
                className="btn btn-sm ask-hearth-trigger"
                onClick={() => setAskHearthOpen(true)}
                aria-label="Ask Hearth AI"
                title="Ask Hearth AI about your finances"
              >
                <Icon name="sparkles" size={14} />
                <span>Ask Hearth</span>
              </button>

              {(route === "dashboard" || route === "transactions" || route === "spend-pulse") && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setNewTxModalOpen(true)}
                  aria-label="Add Transaction"
                  title="Add Manual Transaction (N)"
                >
                  <Icon name="plus" size={14} />
                  <span>Add transaction</span>
                </button>
              )}

              {route === "accounts" && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={openConnectionModal}
                  aria-label="Connect Bank"
                >
                  <Icon name="plus" size={14} />
                  <span>Connect bank</span>
                </button>
              )}
            </div>
          </header>

          <main className={`page-scroll ${meta.flush ? "flush" : ""}`}>
            {showOutdatedVaultBanner && primaryVault && latestVaultRelease && (
              <div
                className="card"
                role="status"
                data-testid="vault-outdated-banner"
                style={{
                  margin: meta.flush ? "12px 16px 0" : "0 0 14px",
                  padding: "10px 14px",
                  borderColor: "var(--amber)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <Icon name="alert" size={14} />
                  <span>
                    {isUpdatingVault ? (
                      <>
                        Updating Privacy Vault <strong>{primaryVault.device_name}</strong> to{" "}
                        <strong>v{latestVaultRelease.version}</strong>…
                      </>
                    ) : (
                      <>
                        Privacy Vault <strong>{primaryVault.device_name}</strong> is outdated (
                        <span className="mono">v{primaryVault.app_version}</span> →{" "}
                        <span className="mono">v{latestVaultRelease.version}</span>).
                      </>
                    )}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  {currentUser?.role === "admin" &&
                    vaultOverview?.connected &&
                    primaryVault.supports_remote_update && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={isUpdatingVault}
                        onClick={() => void triggerVaultUpdate(primaryVault.id)}
                      >
                        {isUpdatingVault ? "Updating…" : "Update Vault Now"}
                      </button>
                    )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setRoute("vault")}
                  >
                    Vault Settings
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    aria-label="Dismiss vault update notice"
                    onClick={() => setDismissedVaultVersion(latestVaultRelease.version)}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              </div>
            )}

            {edition === "saas" && entitlement && !entitlement.is_writable && (
              <div
                className="card"
                role="alert"
                data-testid="trial-expired-banner"
                style={{
                  margin: meta.flush ? "12px 16px 0" : "0 0 14px",
                  padding: "10px 14px",
                  borderColor: "var(--amber)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 12 }}>
                  <strong>Read-Only Mode:</strong>{" "}
                  {entitlement.read_only_reason ?? "Your trial has ended. Export stays unlocked."}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <a className="btn btn-sm" href={api.getExportJsonUrl()} download>
                    Export JSON
                  </a>
                  <a className="btn btn-sm" href={api.getExportCsvUrl()} download>
                    Export CSV
                  </a>
                </div>
              </div>
            )}
            {children}
          </main>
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
              placeholder="Jump to view, account, or run quick action..."
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
              onKeyDown={handleCmdKeyDown}
              autoFocus
              aria-label="Command Palette Search"
            />
            <div className="cmd-list" role="listbox" aria-label="Commands">
              {groupedCmds.map(({ group, items }) => (
                <div key={group}>
                  <div className="cmd-group-label">{group}</div>
                  {items.map(({ item, flatIndex }) => {
                    const isActive = flatIndex === cmdActiveIndex;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          if (el) cmdItemRefs.current.set(flatIndex, el);
                          else cmdItemRefs.current.delete(flatIndex);
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={`cmd-item ${isActive ? "active" : ""}`}
                        onMouseEnter={() => setCmdActiveIndex(flatIndex)}
                        onClick={() => executeCommand(item)}
                      >
                        <span style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                          <Icon name={item.icon} size={14} />
                          <span style={{ minWidth: 0 }}>
                            <span style={{ display: "block", fontSize: 13 }}>{item.label}</span>
                            {item.sublabel && (
                              <span
                                style={{
                                  display: "block",
                                  fontSize: 11,
                                  color: "var(--text-muted)",
                                }}
                              >
                                {item.sublabel}
                              </span>
                            )}
                          </span>
                        </span>
                        <KeyboardHint keys={item.hint} />
                      </button>
                    );
                  })}
                </div>
              ))}
              {cmdActions.length === 0 && (
                <div style={{ padding: "14px 12px", color: "var(--text-muted)", fontSize: 12 }}>
                  No matching commands.
                </div>
              )}
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "7px 12px",
                borderTop: "1px solid var(--border-hairline)",
                fontSize: 11,
                color: "var(--text-muted)",
              }}
            >
              <span>↑↓ Navigate · ↵ Run · Esc Close</span>
              <span className="tabular-nums">{cmdActions.length} results</span>
            </div>
          </div>
        </div>
      )}

      {/* New Manual Transaction Modal (N) */}
      <NewTransactionModal />

      {/* Ask Hearth AI Dialog */}
      <AskHearthModal open={askHearthOpen} onClose={() => setAskHearthOpen(false)} />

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
                ["N", "New Manual Transaction"],
                ["/", "Focus Ledger Search"],
                ["J / K", "Next / Previous Row"],
                ["V", "Review & Lock Category"],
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
