import React from "react";
import type { CashFlowReport } from "../../contracts/types";
import { usePrivacyBlurOptional } from "../../state/AppContext";
import { formatCents } from "./MoneyCell";

interface SankeyChartProps {
  report: CashFlowReport;
  height?: number;
}

export const SankeyChart: React.FC<SankeyChartProps> = ({ report, height = 220 }) => {
  const blurred = usePrivacyBlurOptional();
  const width = 620;
  const padY = 16;
  const usableH = height - padY * 2;
  const totalIn = Math.max(report.income_cents, 1);

  const leftX = 12;
  const midX = 250;
  const rightX = 468;
  const nodeW = 10;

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

  // Position left income nodes
  let curLeftY = padY;
  const leftNodes = report.income_sources.map((src) => {
    const h = Math.max(14, (src.amount_cents / totalIn) * (usableH - (report.income_sources.length - 1) * 8));
    const node = { ...src, y: curLeftY, h };
    curLeftY += h + 8;
    return node;
  });

  // Position right expense + savings nodes
  let curRightY = padY;
  const rightGap = 8;
  const availRightH = usableH - Math.max(0, outItems.length - 1) * rightGap;
  const rightNodes = outItems.map((item) => {
    const h = Math.max(14, (item.amount_cents / totalOut) * availRightH);
    const node = { ...item, y: curRightY, h };
    curRightY += h + rightGap;
    return node;
  });

  const midH = Math.min(usableH, Math.max(40, curRightY - padY - rightGap));
  const midY = padY + (usableH - midH) / 2;

  let midInOffset = midY;
  let midOutOffset = midY;

  const ribbonPath = (x0: number, y0: number, h0: number, x1: number, y1: number, h1: number) => {
    const cx = (x0 + x1) / 2;
    return `M ${x0} ${y0} C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1} L ${x1} ${y1 + h1} C ${cx} ${y1 + h1}, ${cx} ${y0 + h0}, ${x0} ${y0 + h0} Z`;
  };

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label="Monthly Cash Flow Sankey diagram"
    >
      {/* Left -> Mid ribbons */}
      {leftNodes.map((ln) => {
        const segH = (ln.amount_cents / totalIn) * midH;
        const path = ribbonPath(leftX + nodeW, ln.y, ln.h, midX, midInOffset, segH);
        midInOffset += segH;
        return (
          <path
            key={`l-${ln.id}`}
            d={path}
            fill="var(--chart-income)"
            fillOpacity={0.22}
          />
        );
      })}

      {/* Mid -> Right ribbons */}
      {rightNodes.map((rn) => {
        const segH = (rn.amount_cents / totalOut) * midH;
        const path = ribbonPath(midX + nodeW, midOutOffset, segH, rightX, rn.y, rn.h);
        midOutOffset += segH;
        return (
          <path
            key={`r-${rn.id}`}
            d={path}
            fill={rn.color}
            fillOpacity={0.28}
          />
        );
      })}

      {/* Left Income Nodes */}
      {leftNodes.map((ln) => (
        <g key={ln.id}>
          <rect x={leftX} y={ln.y} width={nodeW} height={ln.h} rx="2" fill="var(--chart-income)" />
          <text
            x={leftX + nodeW + 8}
            y={ln.y + ln.h / 2 - 2}
            fill="var(--text-primary)"
            fontSize="11"
            fontWeight="500"
          >
            {ln.label}
          </text>
          <text
            x={leftX + nodeW + 8}
            y={ln.y + ln.h / 2 + 11}
            fill="var(--text-muted)"
            fontSize="10"
            className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
          >
            {formatCents(ln.amount_cents)}
          </text>
        </g>
      ))}

      {/* Center Cash Pool Node */}
      <rect x={midX} y={midY} width={nodeW} height={midH} rx="2" fill="var(--accent-text)" fillOpacity={0.75} />
      <text
        x={midX + nodeW / 2}
        y={midY - 5}
        textAnchor="middle"
        fill="var(--text-muted)"
        fontSize="10"
      >
        Total Inflow
      </text>

      {/* Right Expense & Savings Nodes */}
      {rightNodes.map((rn) => (
        <g key={rn.id}>
          <rect x={rightX} y={rn.y} width={nodeW} height={rn.h} rx="2" fill={rn.color} />
          <text
            x={rightX + nodeW + 8}
            y={rn.y + rn.h / 2 + 3}
            fill="var(--text-primary)"
            fontSize="11"
            fontWeight={rn.kind === "savings" ? "600" : "400"}
          >
            {rn.label}
          </text>
          <text
            x={width - 8}
            y={rn.y + rn.h / 2 + 3}
            textAnchor="end"
            fill={rn.kind === "savings" ? "var(--green)" : "var(--text-secondary)"}
            fontSize="10.5"
            className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
          >
            {formatCents(rn.amount_cents, { compact: true })}
          </text>
        </g>
      ))}
    </svg>
  );
};
