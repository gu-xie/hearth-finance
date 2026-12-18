/**
 * On-demand Plaid Link v2 loader, OAuth redirect recovery helpers, and curated
 * popular US institution catalog.
 *
 * Privacy invariant: the Plaid Link script is NEVER included in `index.html` and
 * is ONLY injected into the DOM when the user explicitly clicks a Plaid connect
 * or reconnect action. Zero network requests are made to Plaid on page load.
 */

export const PLAID_LINK_SCRIPT_URL = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
export const SIMPLEFIN_CREATE_URL = "https://beta-bridge.simplefin.org/simplefin/create";

const OAUTH_STORAGE_KEY = "hearth_plaid_oauth_pending";
const SCRIPT_LOAD_TIMEOUT_MS = 12_000;

export interface PopularInstitution {
  id: string;
  name: string;
  monogram: string;
  category: "Bank" | "Card" | "Investments";
  keywords: string[];
}

export const POPULAR_INSTITUTIONS: readonly PopularInstitution[] = [
  { id: "ins_56", name: "Chase", monogram: "CH", category: "Bank", keywords: ["jpmorgan", "sapphire", "freedom"] },
  { id: "ins_127989", name: "Bank of America", monogram: "BA", category: "Bank", keywords: ["bofa", "merrill"] },
  { id: "ins_127991", name: "Wells Fargo", monogram: "WF", category: "Bank", keywords: ["wells"] },
  { id: "ins_10", name: "American Express", monogram: "AX", category: "Card", keywords: ["amex", "platinum", "gold"] },
  { id: "ins_128026", name: "Capital One", monogram: "C1", category: "Card", keywords: ["venture", "quicksilver", "360"] },
  { id: "ins_5", name: "Citibank", monogram: "CI", category: "Bank", keywords: ["citi", "costco"] },
  { id: "ins_12", name: "Fidelity", monogram: "FD", category: "Investments", keywords: ["401k", "ira", "brokerage"] },
  { id: "ins_115617", name: "Vanguard", monogram: "VG", category: "Investments", keywords: ["401k", "ira", "etf"] },
  { id: "ins_43", name: "Charles Schwab", monogram: "CS", category: "Investments", keywords: ["schwab", "td ameritrade"] },
  { id: "ins_116219", name: "Discover", monogram: "DC", category: "Card", keywords: ["discover bank"] },
  { id: "ins_109508", name: "US Bank", monogram: "US", category: "Bank", keywords: ["u.s. bank", "usbank"] },
  { id: "ins_25", name: "Ally Bank", monogram: "AL", category: "Bank", keywords: ["ally", "hysa"] },
];

export interface PlaidLinkInstitutionMeta {
  name?: string | null;
  institution_id?: string | null;
}

export interface PlaidLinkSuccessMetadata {
  institution?: PlaidLinkInstitutionMeta | null;
  accounts?: Array<{ id: string; name?: string; mask?: string; type?: string; subtype?: string }>;
  link_session_id?: string;
}

export interface PlaidLinkExitMetadata {
  institution?: PlaidLinkInstitutionMeta | null;
  status?: string | null;
}

export interface PlaidLinkError {
  error_type?: string;
  error_code?: string;
  error_message?: string;
  display_message?: string | null;
}

export interface PlaidLinkHandler {
  open: () => void;
  exit: (options?: { force?: boolean }, callback?: () => void) => void;
  destroy?: () => void;
}

export interface PlaidLinkCreateConfig {
  token: string;
  receivedRedirectUri?: string;
  onSuccess: (publicToken: string, metadata: PlaidLinkSuccessMetadata) => void;
  onExit?: (err: PlaidLinkError | null, metadata: PlaidLinkExitMetadata) => void;
  onEvent?: (eventName: string, metadata: Record<string, unknown>) => void;
}

export interface PlaidGlobal {
  create: (config: PlaidLinkCreateConfig) => PlaidLinkHandler;
}

declare global {
  interface Window {
    Plaid?: PlaidGlobal;
  }
}

let scriptPromise: Promise<PlaidGlobal> | null = null;

/** Resets the cached script loader promise (used by tests). */
export function resetPlaidScriptLoaderForTests(): void {
  scriptPromise = null;
}

/** Lazy-loads `link-initialize.js` on demand, reusing an existing `window.Plaid` if present. */
export function loadPlaidLinkScript(): Promise<PlaidGlobal> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Plaid Link requires a browser environment."));
  }
  if (window.Plaid && typeof window.Plaid.create === "function") {
    return Promise.resolve(window.Plaid);
  }
  if (scriptPromise) {
    return scriptPromise;
  }

  scriptPromise = new Promise<PlaidGlobal>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${PLAID_LINK_SCRIPT_URL}"]`,
    );
    const script = existing ?? document.createElement("script");
    let settled = false;

    const cleanup = () => {
      window.clearTimeout(timer);
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      scriptPromise = null;
      if (!existing && script.parentNode) {
        script.parentNode.removeChild(script);
      }
      reject(new Error(message));
    };

    const onLoad = () => {
      if (settled) return;
      if (window.Plaid && typeof window.Plaid.create === "function") {
        settled = true;
        cleanup();
        resolve(window.Plaid);
      } else {
        fail("Plaid Link loaded without initializing window.Plaid.");
      }
    };

    const onError = () => {
      fail(
        "Could not load Plaid Link. If you just saved Plaid API keys, refresh the page once so the updated security policy takes effect. Otherwise check your connection or use SimpleFIN Bridge.",
      );
    };

    const timer = window.setTimeout(() => {
      fail("Timed out loading Plaid Link. Please try again or use SimpleFIN Bridge.");
    }, SCRIPT_LOAD_TIMEOUT_MS);

    script.addEventListener("load", onLoad);
    script.addEventListener("error", onError);

    if (!existing) {
      script.src = PLAID_LINK_SCRIPT_URL;
      script.async = true;
      document.head.appendChild(script);
    }
  });

  return scriptPromise;
}

export async function openPlaidLink(config: PlaidLinkCreateConfig): Promise<PlaidLinkHandler> {
  const plaid = await loadPlaidLinkScript();
  const handler = plaid.create(config);
  handler.open();
  return handler;
}

export interface PendingPlaidOAuth {
  link_token: string;
  mode: "managed" | "byo";
  connection_id?: string;
  institution_name?: string;
  institution_id?: string;
  created_at: number;
}

export function savePendingPlaidOAuth(pending: Omit<PendingPlaidOAuth, "created_at">): void {
  try {
    window.sessionStorage.setItem(
      OAUTH_STORAGE_KEY,
      JSON.stringify({ ...pending, created_at: Date.now() }),
    );
  } catch {
    // Ignore storage quota/privacy-mode errors
  }
}

export function readPendingPlaidOAuth(): PendingPlaidOAuth | null {
  try {
    const raw = window.sessionStorage.getItem(OAUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPlaidOAuth>;
    if (!parsed.link_token || (parsed.mode !== "managed" && parsed.mode !== "byo")) {
      return null;
    }
    // Expire pending OAuth sessions after 30 minutes.
    if (typeof parsed.created_at === "number" && Date.now() - parsed.created_at > 30 * 60 * 1000) {
      window.sessionStorage.removeItem(OAUTH_STORAGE_KEY);
      return null;
    }
    return {
      link_token: parsed.link_token,
      mode: parsed.mode,
      connection_id: parsed.connection_id,
      institution_name: parsed.institution_name,
      institution_id: parsed.institution_id,
      created_at: parsed.created_at ?? Date.now(),
    };
  } catch {
    return null;
  }
}

export function clearPendingPlaidOAuth(): void {
  try {
    window.sessionStorage.removeItem(OAUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function getPlaidOAuthRedirectUri(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const { protocol, hostname, host, pathname } = window.location;
  const isLocal = hostname === "localhost" || hostname === "127.0.0.1";
  if (protocol === "https:" || (protocol === "http:" && isLocal)) {
    return `${protocol}//${host}${pathname}`;
  }
  return undefined;
}
