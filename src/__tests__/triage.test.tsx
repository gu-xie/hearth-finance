import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../App";

describe("Keyboard Triage & Privacy Blur", () => {
  it("supports J/K navigation, V review, and Z undo in Triage Inbox", async () => {
    render(<App initialRoute="transactions" />);

    // Wait for triage rows to load
    const row0 = await screen.findByTestId("tx-row-0");
    expect(row0).toHaveAttribute("data-focused", "true");
    const firstMerchant = row0.textContent ?? "";
    expect(firstMerchant).toContain("Blue Bottle Coffee");

    // Press J to move down to row 1 and auto-expand its inline drawer
    fireEvent.keyDown(window, { key: "j" });
    await waitFor(() => {
      expect(screen.getByTestId("tx-row-1")).toHaveAttribute("data-focused", "true");
      expect(screen.getByTestId("tx-row-1")).toHaveAttribute("aria-expanded", "true");
    });

    // Press K to move back up to row 0 and auto-expand its inline drawer
    fireEvent.keyDown(window, { key: "k" });
    await waitFor(() => {
      expect(screen.getByTestId("tx-row-0")).toHaveAttribute("data-focused", "true");
      expect(screen.getByTestId("tx-row-0")).toHaveAttribute("aria-expanded", "true");
    });

    // Press X to multi-select row 0, then Escape to clear selection
    fireEvent.keyDown(window, { key: "x" });
    const checkbox0 = screen.getByLabelText("Select Blue Bottle Coffee") as HTMLInputElement;
    expect(checkbox0.checked).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(checkbox0.checked).toBe(false);

    // Press V to mark Blue Bottle Coffee reviewed (removes it from Triage Inbox)
    fireEvent.keyDown(window, { key: "v" });
    await waitFor(() => {
      expect(screen.getByTestId("tx-row-0")).not.toHaveTextContent("Blue Bottle Coffee");
    });

    // Press Z to undo review (restores Blue Bottle Coffee to Triage Inbox)
    fireEvent.keyDown(window, { key: "z" });
    await waitFor(() => {
      expect(screen.getByTestId("tx-row-0")).toHaveTextContent("Blue Bottle Coffee");
    });
  });

  it("toggles .privacy-blur on all MoneyCells when pressing P", async () => {
    render(<App initialRoute="transactions" />);

    await screen.findByTestId("tx-row-0");
    const cells = screen.getAllByTestId("money-cell");
    expect(cells.length).toBeGreaterThan(0);
    expect(cells[0]).not.toHaveClass("privacy-blur");

    fireEvent.keyDown(window, { key: "p" });
    await waitFor(() => {
      expect(screen.getAllByTestId("money-cell")[0]).toHaveClass("privacy-blur");
    });

    fireEvent.keyDown(window, { key: "p" });
    await waitFor(() => {
      expect(screen.getAllByTestId("money-cell")[0]).not.toHaveClass("privacy-blur");
    });
  });
});
