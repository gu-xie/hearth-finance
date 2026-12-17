import React from "react";
import type { PrivacyScope } from "../../contracts/types";
import { Icon } from "./Icon";

interface PrivacyBadgeProps {
  scope: PrivacyScope;
  host?: string;
  className?: string;
}

export const PrivacyBadge: React.FC<PrivacyBadgeProps> = ({ scope, host, className = "" }) => {
  let scopeClass = "badge-local";
  let label = "Stays on this server";

  switch (scope) {
    case "on_this_host":
      scopeClass = "badge-local";
      label = "Stays on this server";
      break;
    case "on_your_network":
      scopeClass = "badge-lan";
      label = "Stays on your network";
      break;
    case "external_host":
      scopeClass = "badge-cloud";
      label = `Sends summary to ${host || "external host"}`;
      break;
    case "blocked":
      scopeClass = "badge-blocked";
      label = "Blocked by Local-Only Mode";
      break;
  }

  return (
    <span
      className={`badge ${scopeClass} ${className}`.trim()}
      data-privacy-scope={scope}
      title={host ? `${label} (${host})` : label}
    >
      <Icon name={scope === "blocked" ? "lock" : "shield"} size={11} />
      <span>{label}</span>
    </span>
  );
};
