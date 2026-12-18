const PENDING_PAIR_CODE_KEY = "hearth_pending_pair_code";

export function readUrlPairCode(): string {
  if (typeof window === "undefined") return "";
  const hashQuery = window.location.hash.split("?")[1] ?? "";
  const fromHash = new URLSearchParams(hashQuery).get("code");
  if (fromHash?.trim()) return fromHash.trim().toUpperCase();
  const fromSearch = new URLSearchParams(window.location.search).get("code");
  return fromSearch?.trim().toUpperCase() ?? "";
}

export function savePendingPairCode(code: string): void {
  if (typeof window === "undefined") return;
  const trimmed = code.trim().toUpperCase();
  if (!trimmed) return;
  try {
    window.sessionStorage.setItem(PENDING_PAIR_CODE_KEY, trimmed);
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

export function readPendingPairCode(): string {
  const fromUrl = readUrlPairCode();
  if (fromUrl) {
    savePendingPairCode(fromUrl);
    return fromUrl;
  }
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(PENDING_PAIR_CODE_KEY)?.trim().toUpperCase() ?? "";
  } catch {
    return "";
  }
}

export function clearPendingPairCode(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(PENDING_PAIR_CODE_KEY);
  } catch {
    // Ignore storage access errors
  }
}
