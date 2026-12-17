import React from "react";
import type { RouteId } from "./contracts/types";
import { AppProvider, useApp } from "./state/AppContext";
import { AccountsPage } from "./ui/accounts/AccountsPage";
import { AuthPage } from "./ui/auth/AuthPage";
import { DashboardPage } from "./ui/dashboard/DashboardPage";
import { ImportPage } from "./ui/import/ImportPage";
import { AppShell } from "./ui/layout/AppShell";
import { RecurringPage } from "./ui/recurring/RecurringPage";
import { ReportsPage } from "./ui/reports/ReportsPage";
import { RulesPage } from "./ui/rules/RulesPage";
import { SettingsPage } from "./ui/settings/SettingsPage";
import { SpendPulsePage } from "./ui/spend-pulse/SpendPulsePage";
import { TransactionsPage } from "./ui/transactions/TransactionsPage";

const ActiveView: React.FC = () => {
  const { route } = useApp();

  switch (route) {
    case "dashboard":
      return <DashboardPage />;
    case "transactions":
      return <TransactionsPage />;
    case "spend-pulse":
      return <SpendPulsePage />;
    case "accounts":
      return <AccountsPage />;
    case "rules":
      return <RulesPage />;
    case "reports":
      return <ReportsPage />;
    case "recurring":
      return <RecurringPage />;
    case "import":
      return <ImportPage />;
    case "settings":
      return <SettingsPage />;
  }
};

const AppContent: React.FC = () => {
  const { authLoading, demoMode, setupRequired, currentUser } = useApp();

  if (authLoading) {
    return (
      <div className="auth-shell">
        <div className="card auth-card" style={{ textAlign: "center", color: "var(--text-muted)" }}>
          Loading Hearth Finance...
        </div>
      </div>
    );
  }

  if (!demoMode && (setupRequired || !currentUser)) {
    return <AuthPage />;
  }

  return (
    <AppShell>
      <ActiveView />
    </AppShell>
  );
};

export const App: React.FC<{ initialRoute?: RouteId }> = ({ initialRoute = "dashboard" }) => (
  <AppProvider initialRoute={initialRoute}>
    <AppContent />
  </AppProvider>
);

export default App;
