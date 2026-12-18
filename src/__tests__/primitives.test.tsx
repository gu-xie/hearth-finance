import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HearthEmblem } from "../ui/shared/HearthEmblem";
import { MoneyCell } from "../ui/shared/MoneyCell";
import { PrivacyBadge } from "../ui/shared/PrivacyBadge";
import { VariancePill } from "../ui/shared/VariancePill";

describe("PrivacyBadge", () => {
  it("renders all four privacy scopes with strict CSS classes and copy", () => {
    const { container } = render(
      <div>
        <PrivacyBadge scope="on_this_host" />
        <PrivacyBadge scope="on_your_network" />
        <PrivacyBadge scope="external_host" host="api.openai.com" />
        <PrivacyBadge scope="blocked" />
      </div>,
    );

    expect(screen.getByText("Stays on this server")).toBeInTheDocument();
    expect(container.querySelector(".badge-local")).toBeInTheDocument();

    expect(screen.getByText("Stays on your network")).toBeInTheDocument();
    expect(container.querySelector(".badge-lan")).toBeInTheDocument();

    expect(screen.getByText("Sends externally")).toBeInTheDocument();
    expect(screen.getByTitle("Sends externally (api.openai.com)")).toBeInTheDocument();
    expect(container.querySelector(".badge-cloud")).toBeInTheDocument();

    expect(screen.getByText("Blocked by Local-Only Mode")).toBeInTheDocument();
    expect(container.querySelector(".badge-blocked")).toBeInTheDocument();
  });
});

describe("VariancePill", () => {
  it("applies semantic variance classes based on percentage thresholds", () => {
    const { container } = render(
      <div>
        <VariancePill variancePct={-11} />
        <VariancePill variancePct={2} />
        <VariancePill variancePct={19} />
        <VariancePill variancePct={34} />
      </div>,
    );

    expect(container.querySelector(".variance-down")).toHaveTextContent("-11% ↓");
    expect(container.querySelector(".variance-flat")).toHaveTextContent("+2%");
    expect(container.querySelector(".variance-up")).toHaveTextContent("+19% ↑");
    expect(container.querySelector(".variance-spike")).toHaveTextContent("+34% ↑");
  });
});

describe("MoneyCell", () => {
  it("formats integer cents with tabular-nums and applies privacy-blur when enabled", () => {
    const { rerender } = render(<MoneyCell cents={-4599} blurOverride={false} />);
    const cell = screen.getByTestId("money-cell");
    expect(cell).toHaveTextContent("-$45.99");
    expect(cell).toHaveClass("tabular-nums");
    expect(cell).not.toHaveClass("privacy-blur");

    rerender(<MoneyCell cents={325000} showSign blurOverride={true} />);
    expect(cell).toHaveTextContent("+$3,250.00");
    expect(cell).toHaveClass("privacy-blur");
  });
});

describe("HearthEmblem", () => {
  it("renders crisp geometric SVG at requested sizes with unique scoped gradient IDs across instances", () => {
    const { container } = render(
      <div>
        <HearthEmblem />
        <HearthEmblem size={24} className="auth-mark" />
      </div>,
    );

    const svgs = container.querySelectorAll("svg.hearth-emblem");
    expect(svgs).toHaveLength(2);
    expect(svgs[0]).toHaveAttribute("width", "20");
    expect(svgs[0]).toHaveAttribute("height", "20");
    expect(svgs[1]).toHaveAttribute("width", "24");
    expect(svgs[1]).toHaveAttribute("height", "24");
    expect(svgs[1]).toHaveClass("auth-mark");

    const gradientIds = Array.from(container.querySelectorAll("linearGradient")).map((g) => g.getAttribute("id"));
    expect(gradientIds.length).toBeGreaterThanOrEqual(20);
    expect(new Set(gradientIds).size).toBe(gradientIds.length);
  });
});
