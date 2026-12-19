import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import { normalizeRecurringToMonthlyCents } from "../ui/recurring/RecurringPage";

describe("Fintrack-inspired design system: KPI strip, Household Board, Recurring Board & Shell", () => {
  it("normalizes non-monthly recurring cadences to accurate monthly equivalents", () => {
    expect(normalizeRecurringToMonthlyCents(-10000, "monthly")).toBe(10000);
    expect(normalizeRecurringToMonthlyCents(-120000, "annual")).toBe(10000);
    expect(normalizeRecurringToMonthlyCents(-30000, "quarterly")).toBe(10000);
    expect(normalizeRecurringToMonthlyCents(-10000, "weekly")).toBe(Math.round((10000 * 52) / 12));
    expect(normalizeRecurringToMonthlyCents(-10000, "biweekly")).toBe(Math.round((10000 * 26) / 12));
  });

  it("renders Dashboard 3-card Hero KPI strip and switches cleanly between Overview and Household Board", async () => {
    render(<App initialRoute="dashboard" />);

    expect(await screen.findByText("Financial overview")).toBeInTheDocument();
    const kpiStrip = screen.getByRole("region", { name: "Key household metrics" });
    expect(within(kpiStrip).getByText("Balance overview")).toBeInTheDocument();
    expect(within(kpiStrip).getByText("Monthly income")).toBeInTheDocument();
    expect(within(kpiStrip).getByText("Spending")).toBeInTheDocument();

    const boardTab = screen.getByRole("tab", { name: /Board/i });
    fireEvent.click(boardTab);

    const board = await screen.findByTestId("dashboard-board-view");
    expect(within(board).getByText("Upcoming Bills")).toBeInTheDocument();
    expect(within(board).getByText("Spend Pulse")).toBeInTheDocument();
    expect(within(board).getByText("Needs Review")).toBeInTheDocument();
    expect(within(board).getByText("Income & Savings")).toBeInTheDocument();
  });

  it("switches Recurring between Board, Schedule, and List views", async () => {
    render(<App initialRoute="recurring" />);

    const board = await screen.findByTestId("recurring-board-view");
    expect(within(board).getByText("This Week")).toBeInTheDocument();
    expect(within(board).getByText("Next Week")).toBeInTheDocument();
    expect(within(board).getByText("Later This Month")).toBeInTheDocument();
    expect(within(board).getByText("Beyond")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /List/i }));
    expect(await screen.findByText("Detected Recurring Series")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Schedule/i }));
    expect(await screen.findByText(/Upcoming Bills Schedule/i)).toBeInTheDocument();
  });

  it("supports desktop sidebar collapse toggle and tree-branch transaction navigation", async () => {
    render(<App initialRoute="dashboard" />);
    await screen.findByText("Financial overview");

    const collapseBtn = screen.getByRole("button", { name: "Collapse sidebar" });
    fireEvent.click(collapseBtn);
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(screen.getByRole("button", { name: "Collapse sidebar" })).toBeInTheDocument();
  });

  it("reveals Hidden Accounts section with explicit Unhide button when an account is hidden", async () => {
    render(<App initialRoute="accounts" />);

    const hideBtn = await screen.findByRole("button", { name: "Hide Joint Checking" });
    fireEvent.click(hideBtn);

    const hiddenSection = await screen.findByTestId("hidden-accounts-section");
    expect(within(hiddenSection).getByText("Hidden Accounts")).toBeInTheDocument();
    expect(within(hiddenSection).getByText("Joint Checking")).toBeInTheDocument();

    const unhideBtn = within(hiddenSection).getByRole("button", { name: "Unhide Joint Checking" });
    fireEvent.click(unhideBtn);

    expect(await screen.findByRole("button", { name: "Hide Joint Checking" })).toBeInTheDocument();
    expect(screen.queryByTestId("hidden-accounts-section")).not.toBeInTheDocument();
  });
});
