import React from "react";

interface VariancePillProps {
  variancePct: number;
  forceSpike?: boolean;
  className?: string;
}

export const VariancePill: React.FC<VariancePillProps> = ({
  variancePct,
  forceSpike = false,
  className = "",
}) => {
  const rounded = Math.round(variancePct);
  let variant = "variance-flat";
  let arrow = "";

  if (forceSpike || variancePct > 25) {
    variant = "variance-spike";
    arrow = " ↑";
  } else if (variancePct > 5) {
    variant = "variance-up";
    arrow = " ↑";
  } else if (variancePct <= -5) {
    variant = "variance-down";
    arrow = " ↓";
  }

  const sign = rounded > 0 ? "+" : "";

  return (
    <span className={`variance-pill tabular-nums ${variant} ${className}`.trim()}>
      {`${sign}${rounded}%${arrow}`}
    </span>
  );
};
