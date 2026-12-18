import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, ApiError, isUsingDemoAdapter } from "../contracts/api";
import type {
  CloudHouseholdSummary,
  EntitlementSummary,
  MockConnectorMode,
  RouteId,
  SandboxStatus,
  User,
} from "../contracts/types";
import { readPendingPairCode } from "../utils/pairing";

export type VaultConnectionPhase = "idle" | "connecting" | "online" | "offline";

export interface ToastItem {
  id: string;
  message: string;
  canUndo?: boolean;
}

export interface TransactionSearchSeed {
  query: string;
  mode: "triage" | "all";
  nonce: number;
}

const VALID_ROUTES = new Set<RouteId>([
  "dashboard",
  "transactions",
  "spend-pulse",
  "accounts",
  "rules",
  "reports",
  "recurring",
  "import",
  "settings",
  "vault",
  "admin",
]);

const THEME_STORAGE_KEY = "hearth_theme";

function parseHashRoute(hash: string): RouteId | null {
  const cleaned = hash.replace(/^#\/?/, "").split("?")[0]?.trim() ?? "";
  if (cleaned === "vault/pair") {
    return "vault";
  }
  if (VALID_ROUTES.has(cleaned as RouteId)) {
    return cleaned as RouteId;
  }
  return null;
}

function readStoredTheme(): "dark" | "light" {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // Ignore storage access failures in restricted environments
  }
  return "dark";
}

interface AppContextValue {
  route: RouteId;
  setRoute: (r: RouteId) => void;
  theme: "dark" | "light";
  toggleTheme: () => void;
  privacyBlur: boolean;
  togglePrivacyBlur: () => void;
  currentUser: User | null;
  edition: "self_hosted" | "saas";
  authMode: "password" | "google_oauth";
  entitlement: EntitlementSummary | null;
  cloudHousehold: CloudHouseholdSummary | null;
  demoMode: boolean;
  authLoading: boolean;
  setupRequired: boolean;
  authError: string | null;
  users: User[];
  unreviewedCount: number;
  refreshTick: number;
  triggerRefresh: () => void;
  setupAdmin: (input: { email: string; display_name: string; password: string }) => Promise<User>;
  login: (input: { email: string; password: string }) => Promise<User>;
  logout: () => Promise<void>;
  switchUser: (userId: string) => Promise<void>;
  simulateSync: () => Promise<void>;
  simulateFlaky: (input?: { connection_id?: string; mode?: MockConnectorMode }) => Promise<void>;
  resetDemo: () => Promise<void>;
  sandboxStatus: SandboxStatus | null;
  sandboxBusy: boolean;
  loadSampleData: () => Promise<void>;
  clearSampleData: () => Promise<void>;
  transactionSearchSeed: TransactionSearchSeed | null;
  navigateToTransactions: (query?: string, mode?: "triage" | "all") => void;
  consumeTransactionSearchSeed: () => void;
  newTxModalOpen: boolean;
  setNewTxModalOpen: (open: boolean) => void;
  manualAccountModalOpen: boolean;
  setManualAccountModalOpen: (open: boolean) => void;
  openManualAccountModal: () => void;
  connectionModalOpen: boolean;
  setConnectionModalOpen: (open: boolean) => void;
  openConnectionModal: () => void;
  toasts: ToastItem[];
  pushToast: (message: string, canUndo?: boolean) => void;
  dismissToast: (id: string) => void;
  performUndo: () => Promise<void>;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  vaultConnectionPhase: VaultConnectionPhase;
  connectingVaultName: string | null;
  beginVaultConnectionWatch: (deviceName?: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode; initialRoute?: RouteId }> = ({
  children,
  initialRoute,
}) => {
  const [route, setRouteState] = useState<RouteId>(() => {
    if (initialRoute) return initialRoute;
    if (typeof window !== "undefined") {
      return parseHashRoute(window.location.hash) ?? "dashboard";
    }
    return "dashboard";
  });
  const [theme, setTheme] = useState<"dark" | "light">(() => readStoredTheme());
  const [privacyBlur, setPrivacyBlur] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [edition, setEdition] = useState<"self_hosted" | "saas">("self_hosted");
  const [authMode, setAuthMode] = useState<"password" | "google_oauth">("password");
  const [entitlement, setEntitlement] = useState<EntitlementSummary | null>(null);
  const [cloudHousehold, setCloudHousehold] = useState<CloudHouseholdSummary | null>(null);
  const [demoMode, setDemoMode] = useState<boolean>(() => isUsingDemoAdapter());
  const [authLoading, setAuthLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [unreviewedCount, setUnreviewedCount] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [newTxModalOpen, setNewTxModalOpen] = useState(false);
  const [manualAccountModalOpen, setManualAccountModalOpen] = useState(false);
  const [connectionModalOpen, setConnectionModalOpen] = useState(false);
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [transactionSearchSeed, setTransactionSearchSeed] = useState<TransactionSearchSeed | null>(null);
  const [vaultConnectionPhase, setVaultConnectionPhase] = useState<VaultConnectionPhase>("idle");
  const [connectingVaultName, setConnectingVaultName] = useState<string | null>(null);
  const seedNonceRef = useRef(0);
  const vaultWatchSeqRef = useRef(0);

  const setRoute = useCallback((next: RouteId) => {
    setRouteState(next);
    if (typeof window !== "undefined") {
      const targetHash = `#/${next}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash);
      if (parsed) {
        setRouteState(parsed);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (message: string, canUndo = false) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-2), { id, message, canUndo }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    [],
  );

  const navigateToTransactions = useCallback(
    (query = "", mode: "triage" | "all" = "all") => {
      seedNonceRef.current += 1;
      setTransactionSearchSeed({ query, mode, nonce: seedNonceRef.current });
      setRoute("transactions");
    },
    [setRoute],
  );

  const consumeTransactionSearchSeed = useCallback(() => {
    setTransactionSearchSeed(null);
  }, []);

  const openManualAccountModal = useCallback(() => {
    setManualAccountModalOpen(true);
    setRoute("accounts");
  }, [setRoute]);

  const openConnectionModal = useCallback(() => {
    setConnectionModalOpen(true);
    setRoute("accounts");
  }, [setRoute]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let auth;
      try {
        auth = await api.getAuthStatus();
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "Failed to load authentication status";
        setAuthError(msg);
        setCurrentUser(null);
        setDemoMode(isUsingDemoAdapter());
        setUsers([]);
        setUnreviewedCount(0);
        setSandboxStatus(null);
        setAuthLoading(false);
        return;
      }

      if (cancelled) return;
      setCurrentUser(auth.current_user);
      setEdition(auth.edition ?? "self_hosted");
      setAuthMode(auth.auth_mode ?? "password");
      setEntitlement(auth.entitlement ?? null);
      setCloudHousehold(auth.household ?? null);
      setDemoMode(auth.demo_mode);
      setSetupRequired(auth.setup_required);
      setAuthError(null);
      setAuthLoading(false);

      if (!auth.demo_mode && auth.current_user === null) {
        setUsers([]);
        setUnreviewedCount(0);
        setSandboxStatus(null);
        return;
      }

      if (auth.edition === "saas" && auth.current_user && readPendingPairCode()) {
        setRouteState("vault");
      }

      try {
        const [household, unreviewed, sbStatus] = await Promise.all([
          api.getHouseholdUsers(),
          api.getTransactions({ unreviewed_only: true }),
          !auth.demo_mode ? api.getSandboxStatus().catch(() => null) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setUsers(household);
        setUnreviewedCount(unreviewed.length);
        setSandboxStatus(sbStatus);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          setCurrentUser(null);
          setUsers([]);
          setUnreviewedCount(0);
          setSandboxStatus(null);
        } else if (
          err instanceof ApiError &&
          (err.code === "vault_not_paired" || err.code === "vault_offline")
        ) {
          setUsers([]);
          setUnreviewedCount(0);
          setSandboxStatus(null);
        } else {
          pushToast(err instanceof Error ? err.message : "Failed to load household data");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, pushToast]);

  const beginVaultConnectionWatch = useCallback(
    (deviceName?: string) => {
      vaultWatchSeqRef.current += 1;
      const watchSeq = vaultWatchSeqRef.current;
      setVaultConnectionPhase("connecting");
      setConnectingVaultName(deviceName?.trim() || null);

      let attempts = 0;
      const maxAttempts = 30;

      const checkOnce = async () => {
        if (vaultWatchSeqRef.current !== watchSeq) return;
        attempts += 1;
        try {
          const res = await api.getVaults();
          if (vaultWatchSeqRef.current !== watchSeq) return;
          const primary = res.vaults.find((v) => v.is_primary && !v.revoked_at);
          if (primary?.device_name) {
            setConnectingVaultName(primary.device_name);
          }
          if (res.connected) {
            setVaultConnectionPhase("online");
            triggerRefresh();
            pushToast(
              primary?.device_name
                ? `Privacy Vault "${primary.device_name}" is online`
                : "Privacy Vault is online and connected",
            );
            return;
          }
        } catch {
          // Keep polling until connected or timeout
        }

        if (vaultWatchSeqRef.current !== watchSeq) return;
        if (attempts >= maxAttempts) {
          setVaultConnectionPhase("offline");
          return;
        }
        window.setTimeout(() => {
          void checkOnce();
        }, 1000);
      };

      window.setTimeout(() => {
        void checkOnce();
      }, 600);
    },
    [pushToast, triggerRefresh],
  );

  useEffect(() => {
    return () => {
      vaultWatchSeqRef.current += 1;
    };
  }, []);

  const isAuthenticated = demoMode || currentUser !== null;

  useEffect(() => {
    if (!isAuthenticated || isUsingDemoAdapter()) {
      return;
    }
    const refreshEvents = new Set([
      "sync_completed",
      "sync_error",
      "transaction_updated",
      "import_completed",
      "demo_reset",
      "sandbox_updated",
      "connection_health",
      "privacy_updated",
    ]);
    return api.subscribeEvents((eventName) => {
      if (refreshEvents.has(eventName)) {
        triggerRefresh();
      }
    });
  }, [isAuthenticated, triggerRefresh]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === "dark" ? "light" : "dark"));
  }, []);

  const togglePrivacyBlur = useCallback(() => {
    setPrivacyBlur((b) => !b);
  }, []);

  const setupAdmin = useCallback(
    async (input: { email: string; display_name: string; password: string }) => {
      const user = await api.setupAdmin(input);
      setCurrentUser(user);
      setSetupRequired(false);
      setAuthError(null);
      triggerRefresh();
      pushToast(`Household vault initialized for ${user.display_name}`);
      return user;
    },
    [pushToast, triggerRefresh],
  );

  const login = useCallback(
    async (input: { email: string; password: string }) => {
      const user = await api.login(input);
      setCurrentUser(user);
      setSetupRequired(false);
      setAuthError(null);
      triggerRefresh();
      return user;
    },
    [triggerRefresh],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setCurrentUser(null);
      setUsers([]);
      setUnreviewedCount(0);
      setSandboxStatus(null);
      setCommandPaletteOpen(false);
      setShortcutsOpen(false);
      setNewTxModalOpen(false);
      triggerRefresh();
    }
  }, [triggerRefresh]);

  const switchUser = useCallback(
    async (userId: string) => {
      const user = await api.switchDemoUser(userId);
      setCurrentUser(user);
      triggerRefresh();
      pushToast(`Switched household view to ${user.display_name}`);
    },
    [pushToast, triggerRefresh],
  );

  const simulateSync = useCallback(async () => {
    try {
      const res = await api.syncAllConnections();
      triggerRefresh();
      if (res.added === 0 && res.promoted_pending === 0 && res.updated_accounts === 0) {
        pushToast("Sync blocked by Local-Only Mode (logged in What Left My Server)");
      } else {
        pushToast(
          `Sync complete: +${res.added} new, ${res.promoted_pending} pending posted, ${res.updated_accounts} connections healthy`,
        );
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Connection sync failed");
    }
  }, [pushToast, triggerRefresh]);

  const simulateFlaky = useCallback(
    async (input?: { connection_id?: string; mode?: MockConnectorMode }) => {
      try {
        const conn = await api.simulateFlakyConnection(input);
        triggerRefresh();
        pushToast(`Simulated ${conn.status} on ${conn.display_name}`);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : "Failed to simulate flaky connection");
      }
    },
    [pushToast, triggerRefresh],
  );

  const resetDemo = useCallback(async () => {
    try {
      await api.resetDemo();
      triggerRefresh();
      pushToast("Demo household dataset reset to initial state");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to reset demo dataset");
    }
  }, [pushToast, triggerRefresh]);

  const loadSampleData = useCallback(async () => {
    setSandboxBusy(true);
    try {
      const summary = await api.seedSampleData();
      setSandboxStatus({
        has_sample_data: summary.accounts > 0 || summary.transactions > 0,
        sample_accounts: summary.accounts,
        sample_transactions: summary.transactions,
        sample_connections: summary.connections,
      });
      triggerRefresh();
      pushToast(
        `Loaded 12-month sample dataset (${summary.accounts} accounts, ${summary.transactions} transactions)`,
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to load sample dataset");
    } finally {
      setSandboxBusy(false);
    }
  }, [pushToast, triggerRefresh]);

  const clearSampleData = useCallback(async () => {
    setSandboxBusy(true);
    try {
      await api.clearSampleData();
      setSandboxStatus({
        has_sample_data: false,
        sample_accounts: 0,
        sample_transactions: 0,
        sample_connections: 0,
      });
      triggerRefresh();
      pushToast("Cleared sample dataset — real accounts untouched");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to clear sample dataset");
    } finally {
      setSandboxBusy(false);
    }
  }, [pushToast, triggerRefresh]);

  const performUndo = useCallback(async () => {
    try {
      const res = await api.undo();
      if (res.undone) {
        triggerRefresh();
        pushToast(`Undid: ${res.description ?? "last change"}`);
      } else {
        pushToast("Nothing to undo");
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Undo failed");
    }
  }, [pushToast, triggerRefresh]);

  // Global keyboard shortcuts (⌘K, N, P, L, ?, Z, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isAuthenticated) return;

      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((o) => !o);
        return;
      }

      if (e.key === "Escape") {
        setCommandPaletteOpen(false);
        setShortcutsOpen(false);
        setNewTxModalOpen(false);
        return;
      }

      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        setCommandPaletteOpen(false);
        setShortcutsOpen(false);
        setNewTxModalOpen(true);
      } else if (e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPrivacyBlur((b) => !b);
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        setTheme((t) => (t === "dark" ? "light" : "dark"));
      } else if (e.key.toLowerCase() === "z") {
        e.preventDefault();
        void performUndo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isAuthenticated, performUndo]);

  return (
    <AppContext.Provider
      value={{
        route,
        setRoute,
        theme,
        toggleTheme,
        privacyBlur,
        togglePrivacyBlur,
        currentUser,
        edition,
        authMode,
        entitlement,
        cloudHousehold,
        demoMode,
        authLoading,
        setupRequired,
        authError,
        users,
        unreviewedCount,
        refreshTick,
        triggerRefresh,
        setupAdmin,
        login,
        logout,
        switchUser,
        simulateSync,
        simulateFlaky,
        resetDemo,
        sandboxStatus,
        sandboxBusy,
        loadSampleData,
        clearSampleData,
        transactionSearchSeed,
        navigateToTransactions,
        consumeTransactionSearchSeed,
        newTxModalOpen,
        setNewTxModalOpen,
        manualAccountModalOpen,
        setManualAccountModalOpen,
        openManualAccountModal,
        connectionModalOpen,
        setConnectionModalOpen,
        openConnectionModal,
        toasts,
        pushToast,
        dismissToast,
        performUndo,
        commandPaletteOpen,
        setCommandPaletteOpen,
        shortcutsOpen,
        setShortcutsOpen,
        vaultConnectionPhase,
        connectingVaultName,
        beginVaultConnectionWatch,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used inside AppProvider");
  }
  return ctx;
}

export function usePrivacyBlurOptional(): boolean {
  const ctx = useContext(AppContext);
  return ctx?.privacyBlur ?? false;
}
