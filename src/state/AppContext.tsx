import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, ApiError, isUsingDemoAdapter } from "../contracts/api";
import type { MockConnectorMode, RouteId, User } from "../contracts/types";

export interface ToastItem {
  id: string;
  message: string;
  canUndo?: boolean;
}

interface AppContextValue {
  route: RouteId;
  setRoute: (r: RouteId) => void;
  theme: "dark" | "light";
  toggleTheme: () => void;
  privacyBlur: boolean;
  togglePrivacyBlur: () => void;
  currentUser: User | null;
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
  toasts: ToastItem[];
  pushToast: (message: string, canUndo?: boolean) => void;
  dismissToast: (id: string) => void;
  performUndo: () => Promise<void>;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode; initialRoute?: RouteId }> = ({
  children,
  initialRoute = "dashboard",
}) => {
  const [route, setRoute] = useState<RouteId>(initialRoute);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [privacyBlur, setPrivacyBlur] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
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

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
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
        setAuthLoading(false);
        return;
      }

      if (cancelled) return;
      setCurrentUser(auth.current_user);
      setDemoMode(auth.demo_mode);
      setSetupRequired(auth.setup_required);
      setAuthError(null);
      setAuthLoading(false);

      if (!auth.demo_mode && auth.current_user === null) {
        setUsers([]);
        setUnreviewedCount(0);
        return;
      }

      try {
        const [household, unreviewed] = await Promise.all([
          api.getHouseholdUsers(),
          api.getTransactions({ unreviewed_only: true }),
        ]);
        if (cancelled) return;
        setUsers(household);
        setUnreviewedCount(unreviewed.length);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          setCurrentUser(null);
          setUsers([]);
          setUnreviewedCount(0);
        } else {
          pushToast(err instanceof Error ? err.message : "Failed to load household data");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, pushToast]);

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
      setCommandPaletteOpen(false);
      setShortcutsOpen(false);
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

  // Global keyboard shortcuts (⌘K, P, L, ?, Z)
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
        return;
      }

      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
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
        toasts,
        pushToast,
        dismissToast,
        performUndo,
        commandPaletteOpen,
        setCommandPaletteOpen,
        shortcutsOpen,
        setShortcutsOpen,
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
