import { useChartLayout } from "./useChartLayout";
import React, { useId, useMemo, useState } from "react";
import type { NetWorthPoint } from "../../contracts/types";
import { usePrivacyBlurOptional } from "../../state/AppContext";
import { formatYearMonth } from "../../utils/date";
import { Icon } from "./Icon";
import { formatCents } from "./MoneyCell";

export type NetWorthTimeframe = "3M" | "6M" | "1Y";

interface NetWorthChartProps {
  points: NetWorthPoint[];
  timeframe?: NetWorthTimeframe;
  height?: number;
  replay?: boolean;
}

const TIMEFRAME_LIMIT: Record<NetWorthTimeframe, number> = {
  "3M": 3,
  "6M": 6,
  "1Y": 12,
};

function buildSmoothPath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export const NetWorthChart: React.FC<NetWorthChartProps> = ({
  points,
  timeframe = "1Y",
  height = 180,
  replay = false,
}) => {
  const { compact, setContainer } = useChartLayout();
  const blurred = usePrivacyBlurOptional();
  const gradId = useId().replace(/:/g, "");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const series = useMemo(() => {
    const limit = TIMEFRAME_LIMIT[timeframe];
    return points.slice(-limit);
  }, [points, timeframe]);

  const [frame, setFrame] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const lastIndex = series.length - 1;
  const position = Math.min(frame ?? lastIndex, lastIndex);

  React.useEffect(() => {
    if (!playing) return;
    if (position >= lastIndex) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setFrame(position + 1), 760);
    return () => window.clearTimeout(timer);
  }, [playing, position, lastIndex]);

  if (series.length < 2) {
    return (
      <div className="empty-state" style={{ padding: "24px 16px" }} data-testid="net-worth-empty">
        <div className="empty-state-icon">
          <Icon name="pulse" size={16} />
        </div>
        <div className="empty-state-title">Not enough history for a trend line yet</div>
        <div className="empty-state-desc">
          Add accounts, sync bank balances, or load 12-month sample data to track household net worth over time.
        </div>
      </div>
    );
  }

  const width = compact ? 380 : 760;
  const padLeft = 64;
  const padRight = 18;
  const padTop = 16;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const plotBottom = padTop + plotH;

  const values = series.map((p) => p.net_worth_cents);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max((rawMax - rawMin) * 0.14, 10000);
  const minVal = rawMin - pad;
  const maxVal = rawMax + pad;
  const span = Math.max(maxVal - minVal, 1);

  const coords = series.map((pt, idx) => {
    const x = padLeft + (idx / (series.length - 1)) * plotW;
    const y = plotBottom - ((pt.net_worth_cents - minVal) / span) * plotH;
    return { x, y, pt };
  });

  const linePath = buildSmoothPath(coords);
  const first = coords[0];
  const last = coords[coords.length - 1];
  const areaPath = `${linePath} L ${last.x.toFixed(1)} ${plotBottom.toFixed(1)} L ${first.x.toFixed(1)} ${plotBottom.toFixed(1)} Z`;

  const yTicks = [0, 0.33, 0.66, 1].map((ratio) => {
    const value = minVal + (1 - ratio) * span;
    const y = padTop + ratio * plotH;
    return { y, label: formatCents(Math.round(value), { compact: true }) };
  });

  const hovered = hoveredIdx !== null ? coords[hoveredIdx] ?? null : null;
  const cursor = hovered ?? (replay ? coords[position] : null);
  const month = formatYearMonth(series[position].date.slice(0, 7), "long");
  const tooltipOnLeft = hoveredIdx !== null && hoveredIdx > series.length / 2;
  const leftPct = hovered ? (hovered.x / width) * 100 : 0;

  return (
    <div
      ref={setContainer}
      className="chart-wrap"
      onMouseLeave={() => setHoveredIdx(null)}
      data-testid="net-worth-chart"
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: "100%", height: "auto", minHeight: 150, display: "block" }}
        role="img"
        aria-label={`Household Net Worth ${timeframe} trend chart`}
      >
        <defs>
          <linearGradient id={`nw-grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--green)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--green)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal dashed gridlines & Y-axis ticks */}
        {yTicks.map((tick, idx) => (
          <g key={idx}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={tick.y}
              y2={tick.y}
              stroke="var(--chart-grid)"
              strokeWidth="1"
              strokeDasharray="3 4"
            />
            <text
              x={padLeft - 8}
              y={tick.y + 3.5}
              textAnchor="end"
              fill="var(--text-faint)"
              fontSize="10.5"
              className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
            >
              {tick.label}
            </text>
          </g>
        ))}

        {replay && frame !== null && (
          <path d={linePath} fill="none" stroke="var(--text-faint)" strokeOpacity=".42"
            strokeDasharray="4 4" strokeWidth="2" />
        )}
        <g className="worth-history" style={{
          clipPath: replay && frame !== null
            ? `inset(0 ${100 - (coords[position].x / width) * 100}% 0 0)`
            : "none",
        }}>
          {/* Area gradient fill */}
          <path className="worth-area" d={areaPath} fill={`url(#nw-grad-${gradId})`} />

          {/* Smooth net worth line */}
          <path
            className="worth-line"
            pathLength={1}
            d={linePath}
            fill="none"
            stroke="var(--green)"
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>

        {/* Hover crosshair */}
        {cursor && (
          <line
            x1={cursor.x}
            x2={cursor.x}
            y1={padTop}
            y2={plotBottom}
            stroke="var(--border-strong)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
        )}

        {cursor && replay && (
          <circle className="worth-cursor" cx={cursor.x} cy={cursor.y} r="10"
            fill="none" stroke="var(--green)" strokeWidth="1.5" />
        )}

        {/* Data point dots & X-axis labels */}
        {coords.map((c, idx) => {
          const isActive = cursor === c;
          const showLabel =
            series.length <= 6 ||
            idx === 0 ||
            idx === series.length - 1 ||
            (compact ? idx % 3 === 0 : idx % 2 === 0);
          const ym = c.pt.date.slice(0, 7);
          const monthLabel = formatYearMonth(ym, "short").split(" ")[0] ?? ym;
          return (
            <g key={c.pt.date}>
              {isActive && (
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={8}
                  fill="var(--green)"
                  fillOpacity={0.18}
                />
              )}
              <circle
                cx={c.x}
                cy={c.y}
                opacity={replay && frame !== null && idx > position && !isActive ? 0.4 : 1}
                className="worth-point"
                style={{ animationDelay: `${(idx / (coords.length - 1)) * 850}ms` }}
                r={isActive ? 4.5 : 3}
                fill="var(--bg-surface)"
                stroke="var(--green)"
                strokeWidth={isActive ? 2.4 : 1.8}
              />
              {showLabel && (
                <text
                  x={c.x}
                  y={height - 6}
                  textAnchor="middle"
                  fill={isActive ? "var(--text-primary)" : "var(--text-muted)"}
                  fontSize="10.5"
                  fontWeight={isActive ? "600" : "400"}
                  className="tabular-nums"
                >
                  {monthLabel}
                </text>
              )}
            </g>
          );
        })}

        {/* Hover hit targets */}
        {coords.map((c, idx) => {
          const step = plotW / Math.max(series.length - 1, 1);
          const hitX = Math.max(padLeft, c.x - step / 2);
          const hitW = Math.min(width - padRight, c.x + step / 2) - hitX;
          return (
            <rect
              key={`hit-${c.pt.date}`}
              x={hitX}
              y={padTop}
              width={Math.max(hitW, 12)}
              height={plotH}
              fill="transparent"
              style={{ cursor: "crosshair" }}
              onMouseEnter={() => setHoveredIdx(idx)}
            />
          );
        })}
      </svg>

      {replay && (
        <div className="worth-replay">
          <button type="button" className="btn btn-sm"
            aria-label={playing ? "Pause net worth replay" : "Play net worth history"}
            onClick={() => {
              if (!playing && position === lastIndex) setFrame(0);
              setPlaying(!playing);
            }}>
            <span aria-hidden="true">{playing ? "Ⅱ" : "▶"}</span>
            {playing ? "Pause" : position === lastIndex ? "Replay" : "Play"}
          </button>
          <input type="range" min={0} max={lastIndex} value={position}
            aria-label="Net worth month" aria-valuetext={month}
            onChange={event => {
              setPlaying(false);
              setFrame(event.currentTarget.valueAsNumber);
            }} />
          <span className="replay-value">
            {month}
            <b className={blurred ? "privacy-blur" : ""}>
              {formatCents(series[position].net_worth_cents)}
            </b>
          </span>
        </div>
      )}

      {hovered && (
        <div
          className="chart-tooltip"
          style={{
            top: 8,
            left: tooltipOnLeft ? undefined : `min(calc(${leftPct.toFixed(1)}% + 12px), calc(100% - 190px))`,
            right: tooltipOnLeft ? `min(calc(${(100 - leftPct).toFixed(1)}% + 12px), calc(100% - 190px))` : undefined,
          }}
        >
          <div className="chart-tooltip-title">
            {formatYearMonth(hovered.pt.date.slice(0, 7), "long")}
          </div>
          <div className="chart-tooltip-row">
            <span>Net Worth</span>
            <strong
              className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
              style={{ color: "var(--green)" }}
            >
              {formatCents(hovered.pt.net_worth_cents)}
            </strong>
          </div>
          <div className="chart-tooltip-row">
            <span>Assets</span>
            <span className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}>
              {formatCents(hovered.pt.assets_cents)}
            </span>
          </div>
          <div className="chart-tooltip-row">
            <span>Liabilities</span>
            <span className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}>
              {formatCents(-hovered.pt.liabilities_cents)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
