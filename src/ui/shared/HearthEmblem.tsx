import React from "react";

export const HearthEmblem: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <rect
      x="2"
      y="2"
      width="20"
      height="20"
      rx="6"
      fill="var(--bg-elevated)"
      stroke="var(--border-strong)"
      strokeWidth="1.2"
    />
    <path
      d="M12 6.2c1.8 2.1 4.2 4.1 4.2 7.2a4.2 4.2 0 1 1-8.4 0c0-1.6.7-3.1 1.7-4.4.1 1.1.8 1.9 1.6 2.1-.3-1.7.1-3.4.9-4.9z"
      fill="var(--green)"
      fillOpacity="0.88"
    />
  </svg>
);
