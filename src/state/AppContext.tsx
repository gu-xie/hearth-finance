import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "../contracts/api";
import type { RouteId, User } from "../contracts/types";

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
  users: User[];
  unreviewedCount: number;
  refreshTick: number;
  triggerRefresh: () => void;
  switchUser: (userId: string) => Promise<void>;
  simulateSync: () => Promise<void>;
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
  const [demoMode, setDemoMode] = useState(true);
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
      const [auth, household, unreviewed] = await Promise.all([
        api.getAuthStatus(),
        api.getHouseholdUsers(),
        api.getTransactions({ unreviewed_only: true }),
      ]);
      if (cancelled) return;
      setCurrentUser(auth.current_user);
      setDemoMode(auth.demo_mode);
      setUsers(household);
      setUnreviewedCount(unreviewed.length);
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === "dark" ? "light" : "dark"));
  }, []);

  const togglePrivacyBlur = useCallback(() => {
    setPrivacyBlur((b) => !b);
  }, []);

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
    const res = await api.syncAllConnections();
    triggerRefresh();
    if (res.added === 0 && res.promoted_pending === 0 && res.updated_accounts === 0) {
      pushToast("Sync blocked by Local-Only Mode (logged in What Left My Server)");
    } else {
      pushToast(
        `Sync complete: +${res.added} new, ${res.promoted_pending} pending posted, ${res.updated_accounts} connections healthy`,
      );
    }
  }, [pushToast, triggerRefresh]);

  const resetDemo = useCallback(async () => {
    await api.resetDemo();
    triggerRefresh();
    pushToast("Demo household dataset reset to initial state");
  }, [pushToast, triggerRefresh]);

  const performUndo = useCallback(async () => {
    const res = await api.undo();
    if (res.undone) {
      triggerRefresh();
      pushToast(`Undid: ${res.description ?? "last change"}`);
    } else {
      pushToast("Nothing to undo");
    }
  }, [pushToast, triggerRefresh]);

  // Global keyboard shortcuts (⌘K, P, L, ?, Z)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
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
  }, [performUndo]);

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
        users,
        unreviewedCount,
        refreshTick,
        triggerRefresh,
        switchUser,
        simulateSync,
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
