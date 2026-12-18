import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { setDemoAdapterMode } from "../contracts/api";
import type { Account, User } from "../contracts/types";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Issue #24 UX Polish: Command Palette, Onboarding, Charts, Accounts & Manual Tx", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setDemoAdapterMode(true);
  });

  it("navigates Command Palette with ArrowDown/ArrowUp/Enter and updates URL hash", async () => {
    render(<App />);
    await screen.findByText("Household Net Worth");

    // Open Command Palette with Cmd+K
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Command Palette" });
    const search = within(dialog).getByLabelText("Command Palette Search");

    // Grouped sections render
    expect(within(dialog).getByText("Views")).toBeInTheDocument();
    expect(within(dialog).getByText("Quick Actions")).toBeInTheDocument();
    await waitFor(() => {
      expect(within(dialog).getByText("Accounts")).toBeInTheDocument();
    });

    // Navigate with ArrowDown / ArrowUp across multiple options
    const allOptions = within(dialog).getAllByRole("option");
    expect(allOptions.length).toBeGreaterThan(2);
    expect(allOptions[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(allOptions[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(search, { key: "ArrowUp" });
    expect(allOptions[0]).toHaveAttribute("aria-selected", "true");

    // Filter to Accounts & Connections view and execute with Enter
    fireEvent.change(search, { target: { value: "Go to Accounts" } });
    const options = within(dialog).getAllByRole("option");
    expect(options.length).toBeGreaterThanOrEqual(1);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    // Press Enter to execute active item
    fireEvent.keyDown(search, { key: "Enter" });

    await screen.findByText("Balance Sheet Summary");
    expect(window.location.hash).toBe("#/accounts");
    expect(screen.queryByRole("dialog", { name: "Command Palette" })).not.toBeInTheDocument();
  });

  it("restores initial route from window.location.hash", async () => {
    window.location.hash = "#/accounts";
    render(<App />);
    await screen.findByText("Balance Sheet Summary");
  });

  it("shows empty-vault onboarding hero and loads 12-month sample data via sandbox API", async () => {
    setDemoAdapterMode(false);

    const adminUser: User = {
      id: "user-admin-1",
      email: "admin@hearth.local",
      display_name: "Jordan Admin",
      role: "admin",
      created_at: "2026-12-17T00:00:00Z",
      updated_at: "2026-12-17T00:00:00Z",
    };

    let seeded = false;
    let seedCalls = 0;

    const seededAccounts: Account[] = [
      {
        id: "sample-acct-checking",
        connection_id: "sample-conn-1",
        owner_user_id: adminUser.id,
        visibility: "shared",
        external_id: null,
        name: "Sample Joint Checking",
        mask: "4821",
        institution_name: "Chase",
        account_type: "checking",
        account_subtype: "checking",
        currency: "USD",
        current_balance_cents: 1250000,
        available_balance_cents: 1250000,
        is_manual: false,
        is_hidden: false,
        created_at: "2026-12-17T00:00:00Z",
        updated_at: "2026-12-17T00:00:00Z",
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const path = new URL(url, "http://localhost").pathname;

        if (path === "/api/v1/auth/status") {
          return jsonResponse({
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: adminUser,
          });
        }
        if (path === "/api/v1/household/users") return jsonResponse([adminUser]);
        if (path === "/api/v1/sandbox/status") {
          return jsonResponse({
            has_sample_data: seeded,
            sample_accounts: seeded ? 1 : 0,
            sample_transactions: seeded ? 42 : 0,
            sample_connections: seeded ? 1 : 0,
          });
        }
        if (path === "/api/v1/sandbox/seed" && init?.method === "POST") {
          seedCalls += 1;
          seeded = true;
          return jsonResponse({
            connections: 1,
            accounts: 1,
            categories: 13,
            tags: 5,
            transactions: 42,
            unreviewed_transactions: 6,
            pending_transactions: 2,
            rules: 3,
            recurring_series: 4,
            saved_reports: 2,
            balance_snapshots: 12,
            network_logs: 4,
          });
        }
        if (path === "/api/v1/accounts") return jsonResponse(seeded ? seededAccounts : []);
        if (path === "/api/v1/accounts/net-worth") {
          return jsonResponse(
            seeded
              ? [
                  { date: "2026-11-01", assets_cents: 1200000, liabilities_cents: 0, net_worth_cents: 1200000 },
                  { date: "2026-12-01", assets_cents: 1250000, liabilities_cents: 0, net_worth_cents: 1250000 },
                ]
              : [],
          );
        }
        if (path === "/api/v1/connections") return jsonResponse([]);
        if (path === "/api/v1/transactions") return jsonResponse([]);
        if (path === "/api/v1/recurring") return jsonResponse([]);
        if (path === "/api/v1/analytics/cash-flow") {
          return jsonResponse({
            month: "2026-12",
            income_cents: seeded ? 900000 : 0,
            expenses_cents: seeded ? 400000 : 0,
            net_savings_cents: seeded ? 500000 : 0,
            savings_rate_pct: seeded ? 55.6 : 0,
            income_sources: seeded ? [{ id: "inc-0", label: "Paychecks", amount_cents: 900000, kind: "income" }] : [],
            expense_groups: seeded ? [{ id: "exp-0", label: "Housing", amount_cents: 400000, kind: "expense" }] : [],
          });
        }
        if (path === "/api/v1/ai/status") {
          return jsonResponse({
            local_only_mode: false,
            decision_profile: {
              id: "off",
              role: "decision",
              name: "Disabled",
              kind: "off",
              endpoint: "",
              host: "127.0.0.1",
              model: "",
              privacy_scope: "on_this_host",
              enabled: false,
            },
            insights_profile: {
              id: "mock-insights",
              role: "insights",
              name: "Local Grounded Insights",
              kind: "local_grounded",
              endpoint: "http://127.0.0.1:11434/v1",
              host: "127.0.0.1",
              model: "qwen2.5:7b-instruct",
              privacy_scope: "on_this_host",
              enabled: true,
            },
            shadow_profile: null,
          });
        }
        return jsonResponse({}, 200);
      }),
    );

    render(<App />);

    // Empty vault shows Welcome onboarding hero and clean empty states (no lonely Total Inflow pill)
    await screen.findByText("Welcome to Hearth Money — Get Started");
    const preview = screen.getByText("Preview dashboard");
    expect(preview.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(preview);
    expect(preview.closest("details")).toHaveAttribute("open");
    expect(screen.getByTestId("net-worth-empty")).toBeInTheDocument();
    expect(screen.getByTestId("sankey-empty")).toBeInTheDocument();
    expect(screen.queryByText("Total Inflow")).not.toBeInTheDocument();

    // Click Load 12-Month Sample Data
    fireEvent.click(screen.getByRole("button", { name: /Load 12-Month Sample Data/i }));

    await waitFor(() => {
      expect(seedCalls).toBe(1);
    });
    // Onboarding hero disappears, charts render, and sidebar Sample Data banner appears
    await screen.findByTestId("net-worth-chart");
    await screen.findByTestId("sankey-chart");
    expect(screen.queryByText("Welcome to Hearth Money — Get Started")).not.toBeInTheDocument();
    expect(screen.getByText("Sample Data")).toBeInTheDocument();
  });

  it("creates a manual account, updates its balance inline, and deletes it on AccountsPage", async () => {
    render(<App initialRoute="accounts" />);
    await screen.findByText("Balance Sheet Summary");

    // Open Add Manual Account modal
    fireEvent.click(screen.getByRole("button", { name: /Add Manual Account/i }));
    const modal = await screen.findByRole("dialog", { name: "Add Manual Account" });

    fireEvent.change(within(modal).getByLabelText("Account Name"), { target: { value: "Treasury Direct" } });
    fireEvent.change(within(modal).getByLabelText("Institution"), { target: { value: "US Treasury" } });
    fireEvent.change(within(modal).getByLabelText("Account Type"), { target: { value: "savings" } });
    fireEvent.change(within(modal).getByLabelText("Starting Balance (USD)"), { target: { value: "10000" } });
    fireEvent.click(within(modal).getByRole("button", { name: "Create Account" }));

    await screen.findByText("Treasury Direct");
    expect(screen.getByText("$10,000.00")).toBeInTheDocument();

    // Inline balance edit
    fireEvent.click(screen.getByRole("button", { name: "Edit balance for Treasury Direct" }));
    const balInput = screen.getByLabelText("Balance for Treasury Direct");
    fireEvent.change(balInput, { target: { value: "12500" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText("$12,500.00");

    // Delete with confirmation
    fireEvent.click(screen.getByRole("button", { name: "Delete Treasury Direct" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.queryByText("Treasury Direct")).not.toBeInTheDocument();
    });
  });

  it("opens New Transaction Modal with N shortcut, submits a manual transaction, and supports Z undo", async () => {
    render(<App initialRoute="transactions" />);
    await screen.findByTestId("tx-row-0");

    // Press N to open New Transaction modal
    fireEvent.keyDown(window, { key: "n" });
    const modal = await screen.findByRole("dialog", { name: "New Transaction" });

    // Wait for accounts to load
    await waitFor(() => {
      expect(within(modal).getByLabelText("Account")).toBeInTheDocument();
    });

    fireEvent.change(within(modal).getByLabelText("Merchant"), { target: { value: "Ballard Farmers Market" } });
    fireEvent.change(within(modal).getByLabelText("Amount (USD)"), { target: { value: "38.50" } });
    // Uncheck "Mark as reviewed immediately" so it appears in Triage Inbox
    fireEvent.click(within(modal).getByLabelText("Mark as reviewed immediately"));
    fireEvent.click(within(modal).getByRole("button", { name: "Add Transaction" }));

    // Toast & new transaction appear (in both list row and inspector)
    await screen.findByText(/Added Ballard Farmers Market/);
    const matches = await screen.findAllByText("Ballard Farmers Market");
    expect(matches.length).toBeGreaterThanOrEqual(1);

    // Press Z to undo
    fireEvent.keyDown(window, { key: "z" });
    await waitFor(() => {
      expect(screen.queryByText("Ballard Farmers Market")).not.toBeInTheDocument();
    });
  });

  it("supports Net Worth timeframe switching and Sankey click-to-drill-down", async () => {
    render(<App />);
    await screen.findByTestId("net-worth-chart");
    await screen.findByTestId("sankey-chart");

    // Switch Net Worth timeframe to 3M
    const btn3M = screen.getByRole("button", { name: "3M" });
    fireEvent.click(btn3M);
    expect(btn3M).toHaveClass("active");

    const month = screen.getByRole("slider", { name: "Net worth month" });
    expect(month).toHaveValue("2");
    fireEvent.click(screen.getByRole("button", { name: "Play net worth history" }));
    expect(month).toHaveValue("0");
    fireEvent.click(screen.getByRole("button", { name: "Pause net worth replay" }));
    fireEvent.change(month, { target: { value: "1" } });
    expect(month).toHaveValue("1");
    fireEvent.click(screen.getByRole("button", { name: "Toggle Privacy Blur" }));
    expect(screen.getByTestId("net-worth-chart").querySelector(".replay-value b")).toHaveClass("privacy-blur");
    fireEvent.click(screen.getByRole("button", { name: "Toggle Privacy Blur" }));
    fireEvent.click(screen.getByRole("button", { name: "6M" }));
    expect(screen.getByRole("slider", { name: "Net worth month" })).toHaveValue("5");

    // Click an expense group on Sankey to drill down to Transactions in All mode
    const housingLabel = screen.getByText("Housing");
    fireEvent.click(housingLabel);

    await screen.findByText("Triage Inbox & Ledger");
    const searchInput = screen.getByPlaceholderText(/Search or filter/i) as HTMLInputElement;
    expect(searchInput.value).toBe("category:Housing");
  });
});
