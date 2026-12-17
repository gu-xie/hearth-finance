import React from "react";
import { usePrivacyBlurOptional } from "../../state/AppContext";

interface MoneyCellProps {
  cents: number;
  showSign?: boolean;
  colorize?: boolean;
  compact?: boolean;
  className?: string;
  blurOverride?: boolean;
}

export function formatCents(cents: number, opts?: { showSign?: boolean; compact?: boolean }): string {
  const neg = cents < 0;
  const absDollars = Math.abs(cents) / 100;
  const formatted = opts?.compact
    ? absDollars >= 1000
      ? `$${(absDollars / 1000).toFixed(1)}k`
      : `$${Math.round(absDollars).toLocaleString("en-US")}`
    : `$${absDollars.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;

  if (neg) return `-${formatted}`;
  if (opts?.showSign && cents > 0) return `+${formatted}`;
  return formatted;
}

export const MoneyCell: React.FC<MoneyCellProps> = ({
  cents,
  showSign = false,
  colorize = false,
  compact = false,
  className = "",
  blurOverride,
}) => {
  const contextBlur = usePrivacyBlurOptional();
  const isBlurred = blurOverride ?? contextBlur;

  const toneClass = colorize
    ? cents > 0
      ? "money-positive"
      : cents < 0
        ? "money-negative"
        : "money-muted"
    : "";

  return (
    <span
      className={`tabular-nums ${toneClass} ${isBlurred ? "privacy-blur" : ""} ${className}`.trim()}
      data-testid="money-cell"
    >
      {formatCents(cents, { showSign, compact })}
    </span>
  );
};
