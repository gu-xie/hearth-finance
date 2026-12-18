import { useChartLayout } from "./useChartLayout";
import React, { useState } from "react";
import type { CashFlowReport } from "../../contracts/types";
import { usePrivacyBlurOptional } from "../../state/AppContext";
import { Icon } from "./Icon";
import { formatCents } from "./MoneyCell";

interface SankeyChartProps {
  report: CashFlowReport;
  height?: number;
  onSelectGroup?: (groupLabel: string, kind: "income" | "expense" | "savings") => void;
}

interface HoveredFlow {
  key: string;
  label: string;
  amount_cents: number;
  pct: number;
  kind: "income" | "expense" | "savings";
}

export const SankeyChart: React.FC<SankeyChartProps> = ({
  report,
  height = 240,
  onSelectGroup,
}) => {
  const { compact, setContainer } = useChartLayout();
  const blurred = usePrivacyBlurOptional();
  const [hovered, setHovered] = useState<HoveredFlow | null>(null);

  const isEmpty =
    report.income_cents <= 0 &&
    report.expenses_cents <= 0 &&
    report.income_sources.length === 0 &&
    report.expense_groups.length === 0;

  if (isEmpty) {
    return (
      <div className="empty-state" style={{ padding: "26px 16px" }} data-testid="sankey-empty">
        <div className="empty-state-icon">
          <Icon name="reports" size={16} />
        </div>
        <div className="empty-state-title">No cash flow activity yet</div>
        <div className="empty-state-desc">
          Log transactions, import your Monarch or bank CSV, or load sample data to see monthly income and spending flows.
        </div>
      </div>
    );
  }

  const width = compact ? 400 : 680;
  const padY = 20;
  const usableH = height - padY * 2;
  const totalIn = Math.max(report.income_cents, 1);

  // Left labels sit cleanly outside the ribbons in x=[0..140]
  const leftX = compact ? 82 : 148;
  const midX = compact ? 154 : 330;
  const rightX = compact ? 222 : 476;
  const nodeW = compact ? 7 : 10;
  const shorten = (text: string, limit: number) =>
    text.length > limit ? text.slice(0, limit - 1) + "…" : text;

  const outItems = [
    ...report.expense_groups.slice(0, 5).map((g, i) => ({
      ...g,
      color:
        i === 0
          ? "var(--chart-expense-1)"
          : i === 1
            ? "var(--chart-expense-2)"
            : i === 2
              ? "var(--chart-expense-4)"
              : "var(--chart-expense-3)",
    })),
    ...(report.net_savings_cents > 0
      ? [
          {
            id: "net-savings",
            label: "Net Savings",
            amount_cents: report.net_savings_cents,
            kind: "savings" as const,
            color: "var(--chart-savings)",
          },
        ]
      : []),
  ];

  const totalOut = Math.max(
    outItems.reduce((s, x) => s + x.amount_cents, 0),
    1,
  );
  const pctDenominator = Math.max(report.income_cents, totalOut, 1);

  // Position left income nodes
  const leftGap = 10;
  let curLeftY = padY;
  const availLeftH = Math.max(40, usableH - Math.max(0, report.income_sources.length - 1) * leftGap);
  const leftNodes = report.income_sources.map((src) => {
    const h = Math.max(18, (src.amount_cents / totalIn) * availLeftH);
    const node = {
      ...src,
      y: curLeftY,
      h,
      pct: Math.round((src.amount_cents / pctDenominator) * 100),
    };
    curLeftY += h + leftGap;
    return node;
  });

  // Position right expense + savings nodes
  const rightGap = 8;
  let curRightY = padY;
  const availRightH = Math.max(40, usableH - Math.max(0, outItems.length - 1) * rightGap);
  const rightNodes = outItems.map((item) => {
    const h = Math.max(16, (item.amount_cents / totalOut) * availRightH);
    const node = {
      ...item,
      y: curRightY,
      h,
      pct: Math.round((item.amount_cents / pctDenominator) * 100),
    };
    curRightY += h + rightGap;
    return node;
  });

  const maxStackH = Math.max(curLeftY - padY - leftGap, curRightY - padY - rightGap, 44);
  const midH = Math.min(usableH, Math.max(44, maxStackH));
  const midY = padY + (usableH - midH) / 2;

  let midInOffset = midY;
  let midOutOffset = midY;

  const ribbonPath = (x0: number, y0: number, h0: number, x1: number, y1: number, h1: number) => {
    const cx = (x0 + x1) / 2;
    return `M ${x0} ${y0} C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1} L ${x1} ${y1 + h1} C ${cx} ${y1 + h1}, ${cx} ${y0 + h0}, ${x0} ${y0 + h0} Z`;
  };

  // Trace the same cubic as the ribbon edges, halfway between them.
  const stream = (from: number, y: number, to: number, endY: number, color: string) => {
    const mid = (from + to) / 2;
    return (
      <path className="flow-stream" pathLength={100} pointerEvents="none"
        d={`M${from} ${y} C${mid} ${y}, ${mid} ${endY}, ${to} ${endY}`}
        stroke={color} fill="none" strokeLinecap="round" />
    );
  };

  const getRibbonOpacity = (key: string) => {
    if (!hovered) return 0.26;
    return hovered.key === key ? 0.55 : 0.12;
  };

  const canDrill = Boolean(onSelectGroup);

  return (
    <div
      ref={setContainer}
      className="chart-wrap"
      onMouseLeave={() => setHovered(null)}
      data-testid="sankey-chart"
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: "100%", height: "auto", display: "block" }}
        role="img"
        aria-label="Monthly Cash Flow Sankey diagram"
      >
        {/* Left -> Mid ribbons */}
        {leftNodes.map((ln) => {
          const key = `l-${ln.id}`;
          const segH = (ln.amount_cents / totalIn) * midH;
          const path = ribbonPath(leftX + nodeW, ln.y, ln.h, midX, midInOffset, segH);
          const center = midInOffset + segH / 2;
          midInOffset += segH;
          return (
            <g key={key} className="flow-ribbon">
              <path
                d={path}
                fill="var(--chart-income)"
                fillOpacity={getRibbonOpacity(key)}
                style={{
                  cursor: canDrill ? "pointer" : "default",
                  transition: "fill-opacity 120ms ease",
                }}
                onMouseEnter={() =>
                  setHovered({
                    key,
                    label: ln.label,
                    amount_cents: ln.amount_cents,
                    pct: ln.pct,
                    kind: "income",
                  })
                }
                onClick={() => onSelectGroup?.(ln.label, "income")}
              />
              {stream(leftX + nodeW, ln.y + ln.h / 2, midX, center, "var(--chart-income)")}
            </g>
          );
        })}

        {/* Mid -> Right ribbons */}
        {rightNodes.map((rn) => {
          const key = `r-${rn.id}`;
          const segH = (rn.amount_cents / totalOut) * midH;
          const path = ribbonPath(midX + nodeW, midOutOffset, segH, rightX, rn.y, rn.h);
          const center = midOutOffset + segH / 2;
          midOutOffset += segH;
          const clickable = canDrill && rn.kind !== "savings";
          return (
            <g key={key} className="flow-ribbon">
              <path
                d={path}
                fill={rn.color}
                fillOpacity={getRibbonOpacity(key)}
                style={{
                  cursor: clickable ? "pointer" : "default",
                  transition: "fill-opacity 120ms ease",
                }}
                onMouseEnter={() =>
                  setHovered({
                    key,
                    label: rn.label,
                    amount_cents: rn.amount_cents,
                    pct: rn.pct,
                    kind: rn.kind,
                  })
                }
                onClick={() => {
                  if (clickable) onSelectGroup?.(rn.label, rn.kind);
                }}
              />
              {stream(midX + nodeW, center, rightX, rn.y + rn.h / 2, rn.color)}
            </g>
          );
        })}

        {/* Left Income Nodes + Outside-Left Labels */}
        {leftNodes.map((ln) => {
          const key = `l-${ln.id}`;
          return (
            <g
              key={ln.id}
              style={{ cursor: canDrill ? "pointer" : "default" }}
              onMouseEnter={() =>
                setHovered({
                  key,
                  label: ln.label,
                  amount_cents: ln.amount_cents,
                  pct: ln.pct,
                  kind: "income",
                })
              }
              onClick={() => onSelectGroup?.(ln.label, "income")}
            >
              <rect x={leftX} y={ln.y} width={nodeW} height={ln.h} rx="2" fill="var(--chart-income)" />
              <text
                x={leftX - 8}
                y={ln.y + ln.h / 2 - 2}
                textAnchor="end"
                fill="var(--text-primary)"
                fontSize="11"
                fontWeight="500"
              >
                {shorten(ln.label, compact ? 11 : 18)}
              </text>
              <text
                x={leftX - 8}
                y={ln.y + ln.h / 2 + 11}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="10"
                className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
              >
                {formatCents(ln.amount_cents, { compact: true })}
              </text>
            </g>
          );
        })}

        {/* Center Cash Pool Node */}
        <rect x={midX} y={midY} width={nodeW} height={midH} rx="2" fill="var(--accent-text)" fillOpacity={0.78} />
        <text
          x={midX + nodeW / 2}
          y={midY - 6}
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="10"
          fontWeight="500"
        >
          Total Inflow
        </text>

        {/* Right Expense & Savings Nodes with % of Inflow Pills */}
        {rightNodes.map((rn) => {
          const key = `r-${rn.id}`;
          const clickable = canDrill && rn.kind !== "savings";
          const cy = rn.y + rn.h / 2;
          return (
            <g
              key={rn.id}
              style={{ cursor: clickable ? "pointer" : "default" }}
              onMouseEnter={() =>
                setHovered({
                  key,
                  label: rn.label,
                  amount_cents: rn.amount_cents,
                  pct: rn.pct,
                  kind: rn.kind,
                })
              }
              onClick={() => {
                if (clickable) onSelectGroup?.(rn.label, rn.kind);
              }}
            >
              <rect x={rightX} y={rn.y} width={nodeW} height={rn.h} rx="2" fill={rn.color} />
              <text
                x={rightX + nodeW + 8}
                y={cy + 3.5}
                fill="var(--text-primary)"
                fontSize="11"
                fontWeight={rn.kind === "savings" ? "600" : "500"}
              >
                {shorten(rn.label, compact ? 12 : 16)}
              </text>
              {/* % of inflow pill */}
              <rect
                x={width - 84}
                y={cy - 8}
                width={32}
                height={16}
                rx="8"
                fill="var(--accent-soft)"
              />
              <text
                x={width - 68}
                y={cy + 3.5}
                textAnchor="middle"
                fill="var(--text-secondary)"
                fontSize="9.5"
                fontWeight="600"
                className="tabular-nums"
              >
                {rn.pct}%
              </text>
              <text
                x={width - 4}
                y={cy + 3.5}
                textAnchor="end"
                fill={rn.kind === "savings" ? "var(--green)" : "var(--text-secondary)"}
                fontSize="10.5"
                fontWeight="500"
                className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
              >
                {formatCents(rn.amount_cents, { compact: true })}
              </text>
            </g>
          );
        })}
      </svg>

      {hovered && (
        <div
          className="chart-tooltip"
          style={{
            top: 6,
            left: hovered.kind === "income" ? "26%" : "36%",
          }}
        >
          <div className="chart-tooltip-title">{hovered.label}</div>
          <div className="chart-tooltip-row">
            <span>Amount</span>
            <strong
              className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
              style={{ color: hovered.kind === "income" || hovered.kind === "savings" ? "var(--green)" : "var(--text-primary)" }}
            >
              {formatCents(hovered.amount_cents)}
            </strong>
          </div>
          <div className="chart-tooltip-row">
            <span>Share of inflow</span>
            <span className="tabular-nums">{hovered.pct}%</span>
          </div>
          {canDrill && hovered.kind !== "savings" && (
            <div style={{ marginTop: 4, fontSize: 10, color: "var(--text-muted)" }}>
              Click to inspect transactions →
            </div>
          )}
        </div>
      )}
    </div>
  );
};
