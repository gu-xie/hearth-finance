/**
 * Lightweight in-memory stale-while-revalidate (SWR) data cache and
 * self-mutation SSE echo suppression for the SPA.
 *
 * Keeps route switches instant (0ms paint from cache with silent background
 * revalidation) and avoids redundant refetch storms when the current tab
 * performs optimistic local mutations.
 */

interface CacheEntry<T> {
  value: T;
  updatedAt: number;
}

const store = new Map<string, CacheEntry<unknown>>();
const suppressedSseUntil = new Map<string, number>();

export const DEFAULT_SSE_ECHO_WINDOW_MS = 2000;

export function getCached<T>(key: string): T | undefined {
  const entry = store.get(key);
  return entry ? (entry.value as T) : undefined;
}

export function hasCached(key: string): boolean {
  return store.has(key);
}

export function setCached<T>(key: string, value: T): T {
  store.set(key, { value, updatedAt: Date.now() });
  return value;
}

export function updateCached<T>(key: string, updater: (prev: T) => T): T | undefined {
  const entry = store.get(key);
  if (!entry) return undefined;
  const next = updater(entry.value as T);
  store.set(key, { value: next, updatedAt: Date.now() });
  return next;
}

export function invalidateCache(prefixes?: string | string[]): void {
  if (!prefixes) {
    store.clear();
    return;
  }
  const list = Array.isArray(prefixes) ? prefixes : [prefixes];
  for (const key of Array.from(store.keys())) {
    if (list.some((prefix) => key === prefix || key.startsWith(prefix))) {
      store.delete(key);
    }
  }
}

export function clearDataCache(): void {
  store.clear();
  suppressedSseUntil.clear();
}

/**
 * Records a local mutation so an immediate server SSE echo of the same event
 * back to this tab does not trigger a redundant full-app refetch storm.
 */
export function markLocalMutation(
  eventName: string,
  windowMs: number = DEFAULT_SSE_ECHO_WINDOW_MS,
): void {
  suppressedSseUntil.set(eventName, Date.now() + windowMs);
}

export function shouldSuppressSseEcho(eventName: string): boolean {
  const until = suppressedSseUntil.get(eventName);
  if (until === undefined) return false;
  if (Date.now() <= until) {
    return true;
  }
  suppressedSseUntil.delete(eventName);
  return false;
}

export const CACHE_KEYS = {
  accounts: "accounts",
  categories: "categories",
  tags: "tags",
  connections: "connections",
  rules: "rules",
  recurring: "recurring",
  savedReports: "saved-reports",
  aiStatus: "ai-status",
  netWorth: (months: number) => `net-worth:${months}`,
  cashFlow: (month: string) => `cash-flow:${month}`,
  spendPulse: (month: string, baseline: string, paceAdjusted: boolean) =>
    `spend-pulse:${month}:${baseline}:${paceAdjusted ? "1" : "0"}`,
  transactions: (mode: "triage" | "all", query: string) =>
    `transactions:${mode}:${query.trim().toLowerCase()}`,
} as const;
