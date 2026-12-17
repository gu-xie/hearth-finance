import React, { useId } from "react";

export interface HearthEmblemProps {
  size?: number;
  className?: string;
}

/**
 * Hearth Finance geometric sibling emblem (faceted smoked-graphite treasury chalice
 * cradling a sculpted emerald-jade & champagne-gold twisting 3D S-curve ribbon flame).
 * Scopes all SVG gradient IDs via React.useId() so multiple instances never collide.
 */
export const HearthEmblem: React.FC<HearthEmblemProps> = ({ size = 20, className }) => {
  const uid = useId().replace(/:/g, "");
  const spireLeftId = `hf-spire-l-${uid}`;
  const spireRightId = `hf-spire-r-${uid}`;
  const wingLeftId = `hf-wing-l-${uid}`;
  const wingRightId = `hf-wing-r-${uid}`;
  const bevelLeftId = `hf-bevel-l-${uid}`;
  const bevelRightId = `hf-bevel-r-${uid}`;
  const ribbonBackId = `hf-ribbon-back-${uid}`;
  const ribbonLowerId = `hf-ribbon-lower-${uid}`;
  const ribbonUpperId = `hf-ribbon-upper-${uid}`;
  const goldRimId = `hf-gold-rim-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className ? `hearth-emblem ${className}` : "hearth-emblem"}
    >
      <defs>
        <linearGradient id={spireLeftId} x1="3.8" y1="6.8" x2="8.2" y2="12.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#7a8599" />
          <stop offset="100%" stopColor="#38404e" />
        </linearGradient>
        <linearGradient id={spireRightId} x1="20.2" y1="6.8" x2="15.8" y2="12.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#616c7f" />
          <stop offset="100%" stopColor="#282f3a" />
        </linearGradient>
        <linearGradient id={wingLeftId} x1="3.8" y1="9.8" x2="10.2" y2="19.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5e687a" />
          <stop offset="58%" stopColor="#323947" />
          <stop offset="100%" stopColor="#1b2029" />
        </linearGradient>
        <linearGradient id={wingRightId} x1="20.2" y1="9.8" x2="13.8" y2="19.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#485162" />
          <stop offset="58%" stopColor="#272d39" />
          <stop offset="100%" stopColor="#141820" />
        </linearGradient>
        <linearGradient id={bevelLeftId} x1="7.8" y1="14" x2="12" y2="21.8" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3f5a57" />
          <stop offset="100%" stopColor="#171c25" />
        </linearGradient>
        <linearGradient id={bevelRightId} x1="16.2" y1="14" x2="12" y2="21.8" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4c6b66" />
          <stop offset="100%" stopColor="#1a2029" />
        </linearGradient>
        <linearGradient id={ribbonBackId} x1="12" y1="6.8" x2="12" y2="21.4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0a4635" />
          <stop offset="52%" stopColor="#136e51" />
          <stop offset="100%" stopColor="#09382a" />
        </linearGradient>
        <linearGradient id={ribbonLowerId} x1="8.8" y1="18.2" x2="15.4" y2="9.8" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0f5c44" />
          <stop offset="32%" stopColor="#229d72" />
          <stop offset="64%" stopColor="#68f1bd" />
          <stop offset="100%" stopColor="#157556" />
        </linearGradient>
        <linearGradient id={ribbonUpperId} x1="8.6" y1="10.2" x2="13.6" y2="2.2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#146e51" />
          <stop offset="46%" stopColor="#58e8ad" />
          <stop offset="100%" stopColor="#1b8b64" />
        </linearGradient>
        <linearGradient id={goldRimId} x1="9.5" y1="18.8" x2="14.8" y2="3.8" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#d7ad5c" stopOpacity="0.82" />
          <stop offset="44%" stopColor="#fce9b8" stopOpacity="0.98" />
          <stop offset="100%" stopColor="#f3d89b" stopOpacity="0.88" />
        </linearGradient>
      </defs>

      {/* Watertight recessed treasury chalice interior */}
      <path d="M7.6 6.8 8.7 11.8 12 15.2 15.3 11.8 16.4 6.8 17.2 12.2 12 18.4 6.8 12.2Z" fill="#181d26" />
      <path d="M3.8 10.0 7.1 11.8 8.4 14.2Z" fill="#2d3441" />
      <path d="M20.2 10.0 16.9 11.8 15.6 14.2Z" fill="#242a35" />

      {/* Left faceted smoked-graphite treasury spire & outer shield */}
      <path
        d="M3.8 10.0 7.6 6.8 7.1 11.8Z"
        fill={`url(#${spireLeftId})`}
        stroke="rgba(255,255,255,0.22)"
        strokeWidth="0.45"
        strokeLinejoin="round"
      />
      <path
        d="M3.8 10.0 8.4 14.2 7.4 17.2 5.4 17.4Z"
        fill={`url(#${wingLeftId})`}
        stroke="rgba(255,255,255,0.16)"
        strokeWidth="0.45"
        strokeLinejoin="round"
      />
      <path
        d="M8.4 14.2 12 17.2 12 21.8 7.4 17.2Z"
        fill={`url(#${bevelLeftId})`}
        stroke="rgba(164,235,204,0.18)"
        strokeWidth="0.4"
        strokeLinejoin="round"
      />
      <path
        d="M5.4 17.4 7.4 17.2 12 21.8Z"
        fill="#232934"
        stroke="rgba(255,255,255,0.1)"
        strokeWidth="0.4"
        strokeLinejoin="round"
      />

      {/* Right faceted anodized-graphite treasury spire & outer shield */}
      <path
        d="M20.2 10.0 16.4 6.8 16.9 11.8Z"
        fill={`url(#${spireRightId})`}
        stroke="rgba(255,255,255,0.18)"
        strokeWidth="0.45"
        strokeLinejoin="round"
      />
      <path
        d="M20.2 10.0 15.6 14.2 16.6 17.2 18.6 17.4Z"
        fill={`url(#${wingRightId})`}
        stroke="rgba(255,255,255,0.14)"
        strokeWidth="0.45"
        strokeLinejoin="round"
      />
      <path
        d="M15.6 14.2 12 17.2 12 21.8 16.6 17.2Z"
        fill={`url(#${bevelRightId})`}
        stroke="rgba(164,235,204,0.22)"
        strokeWidth="0.4"
        strokeLinejoin="round"
      />
      <path
        d="M18.6 17.4 16.6 17.2 12 21.8Z"
        fill="#1b2029"
        stroke="rgba(255,255,255,0.08)"
        strokeWidth="0.4"
        strokeLinejoin="round"
      />

      {/* Back dark-emerald fold of the twisting S-ribbon */}
      <path
        d="M12 21.4c-.7-2.2-1.2-4.2-1-6 .2-1.6 1.8-2.6 2.6-4 .7-1.2.3-2.5-.9-3.5-1.3-1-2.9-.4-2.9 1.2 0 1.2 1 2 2.2 2.8v9.5Z"
        fill={`url(#${ribbonBackId})`}
      />

      {/* Lower luminous emerald-jade forward sweep */}
      <path
        d="M11.9 21.0c-1.5-2.8-2.4-5.2-1.8-7.2.6-1.7 2.6-2.9 3.6-4.2.3-.5.2-1.1-.1-1.6 1.2.9 1.7 2.2 1.1 3.7-.6 1.5-2.8 2.8-3.3 4.6-.5 1.4-.1 3.0.5 4.7Z"
        fill={`url(#${ribbonLowerId})`}
      />

      {/* Sculpted upper emerald-jade flame crest */}
      <path
        d="M10.4 10.6C8.8 9.3 8.6 7.4 10.0 5.8c1.0-1.2 2.1-2.2 1.9-4.0 1.3 1.2 1.7 2.8.9 4.3-.8 1.4-2.2 2.2-2.3 3.4 0 .4-.1.8-.1 1.1Z"
        fill={`url(#${ribbonUpperId})`}
      />

      {/* Champagne-gold specular highlight rims */}
      <path
        d="M11.3 19.0c-.4-1.7-.1-3.2 1.3-4.6 1.3-1.3 2.2-2.5 2.0-4.0"
        stroke={`url(#${goldRimId})`}
        strokeWidth="0.65"
        strokeLinecap="round"
      />
      <path
        d="M9.8 9.4c-.5-1.1-.1-2.5 1.1-3.8.9-.9 1.4-1.7 1.2-2.9"
        stroke={`url(#${goldRimId})`}
        strokeWidth="0.58"
        strokeLinecap="round"
      />
    </svg>
  );
};
