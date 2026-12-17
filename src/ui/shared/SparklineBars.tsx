import React from "react";

interface SparklineBarsProps {
  values: number[];
  width?: number;
  height?: number;
  highlightLast?: boolean;
}

export const SparklineBars: React.FC<SparklineBarsProps> = ({
  values,
  width = 64,
  height = 20,
  highlightLast = true,
}) => {
  if (!values.length) return null;
  const max = Math.max(...values, 1);
  const gap = 2;
  const barWidth = Math.max(4, (width - gap * (values.length - 1)) / values.length);

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-label="6-month spend trend"
      style={{ display: "block" }}
    >
      {values.map((v, idx) => {
        const ratio = Math.max(0.1, v / max);
        const h = Math.round(ratio * (height - 2));
        const x = idx * (barWidth + gap);
        const y = height - h;
        const isLast = highlightLast && idx === values.length - 1;
        return (
          <rect
            key={idx}
            x={x}
            y={y}
            width={barWidth}
            height={h}
            rx="1.5"
            fill={isLast ? "var(--chart-expense-2)" : "var(--chart-expense-1)"}
            fillOpacity={isLast ? 0.95 : 0.45}
          />
        );
      })}
    </svg>
  );
};
