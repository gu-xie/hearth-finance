import React, { useState } from "react";
import { usePrivacyBlurOptional } from "../../state/AppContext";
import { formatYearMonth } from "../../utils/date";
import { formatCents } from "./MoneyCell";

interface SparklineBarsProps {
  values: number[];
  monthLabels?: string[];
  width?: number;
  height?: number;
  highlightLast?: boolean;
}

export const SparklineBars: React.FC<SparklineBarsProps> = ({
  values,
  monthLabels,
  width = 72,
  height = 24,
  highlightLast = true,
}) => {
  const blurred = usePrivacyBlurOptional();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!values.length) return null;
  const max = Math.max(...values, 1);
  const gap = 3;
  const barWidth = Math.max(5, (width - gap * (values.length - 1)) / values.length);

  const hoveredVal = hoveredIdx !== null ? values[hoveredIdx] : null;
  const hoveredMonth =
    hoveredIdx !== null && monthLabels && monthLabels[hoveredIdx]
      ? formatYearMonth(monthLabels[hoveredIdx], "short")
      : hoveredIdx !== null
        ? `Month ${hoveredIdx + 1}`
        : null;

  return (
    <div
      style={{ position: "relative", display: "inline-flex", alignItems: "center" }}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-label="6-month spend trend"
        style={{ display: "block", overflow: "visible" }}
      >
        {values.map((v, idx) => {
          const ratio = v === 0 ? 0.08 : Math.max(0.14, v / max);
          const h = Math.round(ratio * (height - 2));
          const x = idx * (barWidth + gap);
          const y = height - h;
          const isLast = highlightLast && idx === values.length - 1;
          const isHovered = hoveredIdx === idx;
          return (
            <rect
              key={idx}
              className="spend-bar"
              x={x}
              y={y}
              width={barWidth}
              height={h}
              rx="2"
              fill={isHovered || isLast ? "var(--chart-expense-2)" : "var(--chart-expense-1)"}
              fillOpacity={isHovered ? 1 : isLast ? 0.92 : 0.45}
              style={{ animationDelay: `${idx * 65}ms`, transition: "fill-opacity 100ms ease", cursor: "pointer" }}
              onMouseEnter={() => setHoveredIdx(idx)}
            />
          );
        })}
      </svg>

      {hoveredVal !== null && hoveredMonth && (
        <div
          className="chart-tooltip"
          style={{
            minWidth: "auto",
            padding: "4px 8px",
            bottom: "calc(100% + 6px)",
            left: "50%",
            transform: "translateX(-50%)",
            whiteSpace: "nowrap",
            fontSize: 11,
          }}
        >
          <span style={{ color: "var(--text-muted)" }}>{hoveredMonth}</span>
          {" · "}
          <strong className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}>
            {formatCents(hoveredVal)}
          </strong>
        </div>
      )}
    </div>
  );
};
