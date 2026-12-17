import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../App";

describe("Spend Pulse Baseline Switching", () => {
  it("switches rolling baselines and toggles Pace Adjusted without planned budgets", async () => {
    render(<App initialRoute="spend-pulse" />);

    await screen.findByText("Category Consumption & Variance");
    expect(screen.getByRole("tab", { name: "vs 6-Mo Avg" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Variance Drivers")).toBeInTheDocument();

    // Switch to vs Last Month
    fireEvent.click(screen.getByRole("tab", { name: "vs Last Month" }));
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "vs Last Month" })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText(/Baseline \(vs Last Month\)/)).toBeInTheDocument();
    });

    // Switch to vs Last Year
    fireEvent.click(screen.getByRole("tab", { name: "vs Last Year" }));
    await waitFor(() => {
      expect(screen.getByText(/Baseline \(vs Last Year\)/)).toBeInTheDocument();
    });

    // Toggle Pace Adjusted off
    const paceCheckbox = screen.getByRole("checkbox");
    expect(paceCheckbox).toBeChecked();
    fireEvent.click(paceCheckbox);
    await waitFor(() => {
      expect(paceCheckbox).not.toBeChecked();
      expect(screen.getByText("Full-month rolling baseline")).toBeInTheDocument();
    });
  });
});
