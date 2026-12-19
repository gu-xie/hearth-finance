import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../contracts/api";
import type { Account, Category, Tag, Transaction } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import {
  CACHE_KEYS,
  getCached,
  getDomainEpoch,
  invalidateCache,
  markLocalMutation,
  setCached,
  trackLocalMutation,
} from "../../state/dataCache";
import { Icon } from "../shared/Icon";
import { KeyboardHint } from "../shared/KeyboardHint";
import { MoneyCell } from "../shared/MoneyCell";
import { PrivacyBadge } from "../shared/PrivacyBadge";

function formatTxDateGroup(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return isoDate;
  const d = new Date(year, month - 1, day);
  if (Number.isNaN(d.getTime())) return isoDate;
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yestIso = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, "0")}-${String(yest.getDate()).padStart(2, "0")}`;
  if (isoDate === todayIso) return "Today";
  if (isoDate === yestIso) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: year !== now.getFullYear() ? "numeric" : undefined,
  });
}

type SimilarPrompt =
  | {
      kind: "category";
      merchantName: string;
      direction: "outflow" | "inflow";
      categoryId: string | null;
      categoryName: string;
      matchingIds: string[];
    }
  | {
      kind: "merchant";
      fromMerchant: string;
      toMerchant: string;
      direction: "outflow" | "inflow";
      matchingIds: string[];
    };

const ANALYTICS_CACHE_PREFIXES = ["cash-flow:", "spend-pulse:", "net-worth:", "recurring"];

const QUICK_FILTER_CHIPS = [
  { token: "is:unreviewed", label: "is:unreviewed" },
  { token: "is:pending", label: "is:pending" },
  { token: "amount:>100", label: "amount:>100" },
  { token: "is:transfer", label: "is:transfer" },
] as const;

export const TransactionsPage: React.FC = () => {
  const {
    refreshTick,
    triggerRefresh,
    adjustUnreviewedCount,
    setUnreviewedCountExact,
    pushToast,
    setRoute,
    demoMode,
    currentUser,
    sandboxBusy,
    loadSampleData,
    setNewTxModalOpen,
    transactionSearchSeed,
    consumeTransactionSearchSeed,
  } = useApp();

  const initialMode: "triage" | "all" = transactionSearchSeed ? transactionSearchSeed.mode : "triage";
  const initialQuery = transactionSearchSeed?.query ?? "";
  const initialCachedTxs = getCached<Transaction[]>(CACHE_KEYS.transactions(initialMode, initialQuery));

  const [filterMode, setFilterMode] = useState<"triage" | "all">(initialMode);
  const [search, setSearch] = useState(initialQuery);
  const [effectiveSearch, setEffectiveSearch] = useState(initialQuery);

  const [transactions, setTransactions] = useState<Transaction[]>(() => initialCachedTxs ?? []);
  const [categories, setCategories] = useState<Category[]>(
    () => getCached<Category[]>(CACHE_KEYS.categories) ?? [],
  );
  const [accounts, setAccounts] = useState<Account[]>(
    () => getCached<Account[]>(CACHE_KEYS.accounts) ?? [],
  );
  const [tags, setTags] = useState<Tag[]>(() => getCached<Tag[]>(CACHE_KEYS.tags) ?? []);
  const [loaded, setLoaded] = useState(() => initialCachedTxs !== undefined);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [similarPrompt, setSimilarPrompt] = useState<SimilarPrompt | null>(null);
  const [applyingSimilar, setApplyingSimilar] = useState(false);
  const [categorizing, setCategorizing] = useState(false);

  // Inline drawer pickers / modals
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [splitAmounts, setSplitAmounts] = useState<
    Array<{ amount: string; category_id: string; merchant_name: string }>
  >([]);

  // Inline accordion edit field buffers
  const [editMerchant, setEditMerchant] = useState("");
  const [editNotes, setEditNotes] = useState("");

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const categorySelectRef = useRef<HTMLSelectElement | null>(null);
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const txFetchSeqRef = useRef(0);
  const similarLookupSeqRef = useRef(0);
  const inFlightReviewIdsRef = useRef<Set<string>>(new Set());
  const activeViewKey = `${filterMode}::${effectiveSearch.trim().toLowerCase()}`;
  const activeViewKeyRef = useRef(activeViewKey);
  activeViewKeyRef.current = activeViewKey;

  // Clear stale similar-transaction prompt whenever filter, query, or refreshTick changes.
  useEffect(() => {
    similarLookupSeqRef.current += 1;
    setSimilarPrompt(null);
  }, [filterMode, effectiveSearch, refreshTick]);

  useEffect(() => {
    if (!transactionSearchSeed) return;
    setFilterMode(transactionSearchSeed.mode);
    setSearch(transactionSearchSeed.query);
    setEffectiveSearch(transactionSearchSeed.query);
    setFocusedIndex(0);
    consumeTransactionSearchSeed();
  }, [transactionSearchSeed, consumeTransactionSearchSeed]);

  // Debounce typed search queries so typing doesn't fire a request per letter;
  // clearing the input applies immediately.
  useEffect(() => {
    if (search === effectiveSearch) return;
    if (!search.trim()) {
      setEffectiveSearch("");
      return;
    }
    const timer = window.setTimeout(() => {
      setEffectiveSearch(search);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [search, effectiveSearch]);

  // Fetch reference metadata (categories, accounts, tags) independently of search typing.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [cats, accts, tgs] = await Promise.all([
          api.getCategories(),
          api.getAccounts(),
          api.getTags(),
        ]);
        if (cancelled) return;
        setCached(CACHE_KEYS.categories, cats);
        setCached(CACHE_KEYS.accounts, accts);
        setCached(CACHE_KEYS.tags, tgs);
        setCategories(cats);
        setAccounts(accts);
        setTags(tgs);
      } catch (err) {
        if (!cancelled) {
          pushToast(err instanceof Error ? err.message : "Failed to load transaction metadata");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, pushToast]);

  // Sequence-guarded, mutation-epoch-guarded, cache-backed transaction list loader.
  const loadTransactions = useCallback(async () => {
    const seq = ++txFetchSeqRef.current;
    const startEpoch = getDomainEpoch("transactions");
    const cacheKey = CACHE_KEYS.transactions(filterMode, effectiveSearch);
    const cached = getCached<Transaction[]>(cacheKey);
    if (cached !== undefined) {
      setTransactions(cached);
      setFocusedIndex((idx) => (cached.length === 0 ? 0 : Math.min(idx, cached.length - 1)));
      setLoaded(true);
    }
    try {
      const txs = await api.getTransactions({
        q: effectiveSearch.trim() || undefined,
        unreviewed_only: filterMode === "triage",
      });
      if (txFetchSeqRef.current !== seq || getDomainEpoch("transactions") !== startEpoch) return;
      setCached(cacheKey, txs);
      setTransactions(txs);
      setFocusedIndex((idx) => (txs.length === 0 ? 0 : Math.min(idx, txs.length - 1)));
      if (filterMode === "triage" && !effectiveSearch.trim()) {
        setUnreviewedCountExact(txs.length);
      }
      setLoaded(true);
    } catch (err) {
      if (txFetchSeqRef.current !== seq || getDomainEpoch("transactions") !== startEpoch) return;
      setLoaded(true);
      pushToast(err instanceof Error ? err.message : "Failed to load transactions");
    }
  }, [effectiveSearch, filterMode, pushToast, setUnreviewedCountExact]);

  useEffect(() => {
    void loadTransactions();
  }, [loadTransactions, refreshTick]);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const acctById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  const focusedTx = transactions[focusedIndex] ?? null;

  // Sync inline accordion buffers when expanded transaction changes
  const expandedTx = useMemo(
    () => (expandedId ? transactions.find((t) => t.id === expandedId) ?? null : null),
    [expandedId, transactions],
  );

  useEffect(() => {
    setEditMerchant(expandedTx?.merchant_name ?? "");
    setEditNotes(expandedTx?.notes ?? "");
    setTagPickerOpen(false);
  }, [expandedTx?.id, expandedTx?.merchant_name, expandedTx?.notes]);

  // Keep any open drawer synced to the currently focused row (e.g. after V review or Z undo)
  useEffect(() => {
    if (!expandedId) return;
    if (!focusedTx) {
      setExpandedId(null);
    } else if (expandedId !== focusedTx.id) {
      setExpandedId(focusedTx.id);
    }
  }, [expandedId, focusedTx]);

  // Smooth scroll-into-view on keyboard focus navigation
  useEffect(() => {
    const el = rowRefs.current.get(focusedIndex);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [focusedIndex]);

  const mutateVisibleList = useCallback(
    (updater: (cur: Transaction[]) => Transaction[], expectedViewKey?: string) => {
      txFetchSeqRef.current += 1;
      markLocalMutation("transaction_updated");
      const currentKey = CACHE_KEYS.transactions(filterMode, effectiveSearch);
      invalidateCache(["transactions:", ...ANALYTICS_CACHE_PREFIXES]);
      if (expectedViewKey !== undefined && activeViewKeyRef.current !== expectedViewKey) {
        return;
      }
      setTransactions((cur) => {
        const next = updater(cur);
        setCached(currentKey, next);
        setFocusedIndex((idx) => (next.length === 0 ? 0 : Math.min(idx, next.length - 1)));
        return next;
      });
    },
    [filterMode, effectiveSearch],
  );

  const reinsertTransactionSorted = useCallback((list: Transaction[], tx: Transaction): Transaction[] => {
    if (list.some((item) => item.id === tx.id)) {
      return list.map((item) => (item.id === tx.id ? tx : item));
    }
    const next = [...list, tx];
    next.sort((a, b) => {
      if (a.posted_date !== b.posted_date) return b.posted_date.localeCompare(a.posted_date);
      return b.created_at.localeCompare(a.created_at);
    });
    return next;
  }, []);

  const probeSimilarTransactions = useCallback(
    async (
      sourceTx: Transaction,
      intent:
        | { kind: "category"; categoryId: string | null; categoryName: string }
        | { kind: "merchant"; fromMerchant: string; toMerchant: string },
    ) => {
      const lookupMerchant =
        intent.kind === "merchant" ? intent.fromMerchant.trim() : sourceTx.merchant_name.trim();
      if (!lookupMerchant) return;

      const seq = ++similarLookupSeqRef.current;
      try {
        const candidates = await api.getTransactions({ q: lookupMerchant });
        if (similarLookupSeqRef.current !== seq) return;

        const targetLower = lookupMerchant.toLowerCase();
        const matchingIds = candidates
          .filter((t) => {
            if (t.id === sourceTx.id || t.is_hidden) return false;
            if (t.merchant_name.trim().toLowerCase() !== targetLower) return false;
            if (intent.kind === "category" && t.category_id === intent.categoryId) return false;
            return true;
          })
          .map((t) => t.id);

        if (matchingIds.length === 0) {
          setSimilarPrompt(null);
          return;
        }

        const direction = sourceTx.amount_cents < 0 ? "outflow" : "inflow";
        if (intent.kind === "category") {
          setSimilarPrompt({
            kind: "category",
            merchantName: lookupMerchant,
            direction,
            categoryId: intent.categoryId,
            categoryName: intent.categoryName,
            matchingIds,
          });
        } else {
          setSimilarPrompt({
            kind: "merchant",
            fromMerchant: lookupMerchant,
            toMerchant: intent.toMerchant,
            direction,
            matchingIds,
          });
        }
      } catch {
        // Non-critical helper; silently skip if lookup fails
      }
    },
    [],
  );

  const markReviewed = useCallback(
    async (tx: Transaction) => {
      if (inFlightReviewIdsRef.current.has(tx.id)) return;
      inFlightReviewIdsRef.current.add(tx.id);

      const nextReviewed = !tx.is_reviewed;
      const resolvedCategoryId = tx.category_id ?? tx.ai_suggested_category_id ?? null;
      const unreviewedDelta = nextReviewed ? -1 : 1;
      const viewKey = activeViewKeyRef.current;

      // Optimistic 0ms UI update
      mutateVisibleList(
        (cur) =>
          filterMode === "triage" && nextReviewed
            ? cur.filter((item) => item.id !== tx.id)
            : cur.map((item) =>
                item.id === tx.id
                  ? {
                      ...item,
                      is_reviewed: nextReviewed,
                      category_id: resolvedCategoryId,
                      user_locked_category:
                        nextReviewed && resolvedCategoryId ? true : item.user_locked_category,
                    }
                  : item,
              ),
        viewKey,
      );
      setSelectedIds((prev) => {
        if (!prev.has(tx.id)) return prev;
        const next = new Set(prev);
        next.delete(tx.id);
        return next;
      });
      adjustUnreviewedCount(unreviewedDelta);
      pushToast(
        nextReviewed ? `Reviewed ${tx.merchant_name}` : `Marked ${tx.merchant_name} unreviewed`,
        true,
      );

      try {
        await trackLocalMutation(
          api.updateTransaction(tx.id, {
            is_reviewed: nextReviewed,
            category_id: resolvedCategoryId,
            ...(nextReviewed && resolvedCategoryId ? { user_locked_category: true } : {}),
          }),
        );
      } catch (err) {
        // Targeted single-item rollback — never clobbers concurrent sibling edits or a switched view
        mutateVisibleList(
          (cur) =>
            filterMode === "triage" && nextReviewed
              ? reinsertTransactionSorted(cur, tx)
              : cur.map((item) =>
                  item.id === tx.id
                    ? {
                        ...item,
                        is_reviewed: tx.is_reviewed,
                        category_id: tx.category_id,
                        user_locked_category: tx.user_locked_category,
                      }
                    : item,
                ),
          viewKey,
        );
        adjustUnreviewedCount(-unreviewedDelta);
        pushToast(err instanceof Error ? err.message : "Failed to update transaction");
      } finally {
        inFlightReviewIdsRef.current.delete(tx.id);
      }
    },
    [adjustUnreviewedCount, filterMode, mutateVisibleList, pushToast, reinsertTransactionSorted],
  );

  const assignCategory = useCallback(
    async (tx: Transaction, categoryId: string | null) => {
      const name = categoryId ? catById.get(categoryId)?.name ?? "Category" : "Uncategorized";
      const viewKey = activeViewKeyRef.current;

      mutateVisibleList(
        (cur) =>
          cur.map((item) =>
            item.id === tx.id
              ? {
                  ...item,
                  category_id: categoryId,
                  user_locked_category: Boolean(categoryId),
                }
              : item,
          ),
        viewKey,
      );
      if (!categoryId) {
        similarLookupSeqRef.current += 1;
        setSimilarPrompt(null);
      }
      pushToast(`Categorized ${tx.merchant_name} -> ${name}`, true);

      try {
        await trackLocalMutation(
          api.updateTransaction(tx.id, {
            category_id: categoryId,
            user_locked_category: Boolean(categoryId),
          }),
        );
        if (categoryId) {
          void probeSimilarTransactions(tx, {
            kind: "category",
            categoryId,
            categoryName: name,
          });
        }
      } catch (err) {
        mutateVisibleList(
          (cur) =>
            cur.map((item) =>
              item.id === tx.id
                ? {
                    ...item,
                    category_id: tx.category_id,
                    user_locked_category: tx.user_locked_category,
                  }
                : item,
            ),
          viewKey,
        );
        pushToast(err instanceof Error ? err.message : "Failed to update category");
      }
    },
    [catById, mutateVisibleList, probeSimilarTransactions, pushToast],
  );

  const toggleTag = useCallback(
    async (tx: Transaction, tagId: string) => {
      const has = tx.tag_ids.includes(tagId);
      const next = has ? tx.tag_ids.filter((id) => id !== tagId) : [...tx.tag_ids, tagId];
      const viewKey = activeViewKeyRef.current;

      mutateVisibleList(
        (cur) => cur.map((item) => (item.id === tx.id ? { ...item, tag_ids: next } : item)),
        viewKey,
      );
      pushToast(`Updated tags on ${tx.merchant_name}`, true);

      try {
        await trackLocalMutation(api.updateTransaction(tx.id, { tag_ids: next }));
      } catch (err) {
        mutateVisibleList(
          (cur) => cur.map((item) => (item.id === tx.id ? { ...item, tag_ids: tx.tag_ids } : item)),
          viewKey,
        );
        pushToast(err instanceof Error ? err.message : "Failed to update tags");
      }
    },
    [mutateVisibleList, pushToast],
  );

  const commitInlineMerchant = useCallback(
    async (tx: Transaction) => {
      const trimmed = editMerchant.trim();
      if (!trimmed || trimmed === tx.merchant_name) {
        setEditMerchant(tx.merchant_name);
        return;
      }
      const viewKey = activeViewKeyRef.current;

      mutateVisibleList(
        (cur) => cur.map((item) => (item.id === tx.id ? { ...item, merchant_name: trimmed } : item)),
        viewKey,
      );
      pushToast(`Renamed merchant to "${trimmed}"`, true);

      try {
        await trackLocalMutation(api.updateTransaction(tx.id, { merchant_name: trimmed }));
        void probeSimilarTransactions(tx, {
          kind: "merchant",
          fromMerchant: tx.merchant_name,
          toMerchant: trimmed,
        });
      } catch (err) {
        mutateVisibleList(
          (cur) =>
            cur.map((item) =>
              item.id === tx.id ? { ...item, merchant_name: tx.merchant_name } : item,
            ),
          viewKey,
        );
        setEditMerchant(tx.merchant_name);
        pushToast(err instanceof Error ? err.message : "Failed to update merchant name");
      }
    },
    [editMerchant, mutateVisibleList, probeSimilarTransactions, pushToast],
  );

  const commitInlineNotes = useCallback(
    async (tx: Transaction) => {
      if (editNotes === tx.notes) return;
      const viewKey = activeViewKeyRef.current;

      mutateVisibleList(
        (cur) => cur.map((item) => (item.id === tx.id ? { ...item, notes: editNotes } : item)),
        viewKey,
      );
      pushToast(`Saved notes on ${tx.merchant_name}`, true);

      try {
        await trackLocalMutation(api.updateTransaction(tx.id, { notes: editNotes }));
      } catch (err) {
        mutateVisibleList(
          (cur) => cur.map((item) => (item.id === tx.id ? { ...item, notes: tx.notes } : item)),
          viewKey,
        );
        setEditNotes(tx.notes);
        pushToast(err instanceof Error ? err.message : "Failed to save notes");
      }
    },
    [editNotes, mutateVisibleList, pushToast],
  );

  const handleDeleteTx = useCallback(
    async (tx: Transaction) => {
      const unreviewedDelta = tx.is_reviewed ? 0 : -1;
      const viewKey = activeViewKeyRef.current;

      similarLookupSeqRef.current += 1;
      setSimilarPrompt(null);
      mutateVisibleList((cur) => cur.filter((item) => item.id !== tx.id), viewKey);
      setExpandedId((cur) => (cur === tx.id ? null : cur));
      if (unreviewedDelta !== 0) adjustUnreviewedCount(unreviewedDelta);
      pushToast(`Deleted ${tx.merchant_name}`, true);

      try {
        await trackLocalMutation(api.deleteTransaction(tx.id));
      } catch (err) {
        mutateVisibleList((cur) => reinsertTransactionSorted(cur, tx), viewKey);
        if (unreviewedDelta !== 0) adjustUnreviewedCount(-unreviewedDelta);
        pushToast(err instanceof Error ? err.message : "Failed to delete transaction");
      }
    },
    [adjustUnreviewedCount, mutateVisibleList, pushToast, reinsertTransactionSorted],
  );

  const openSplitFor = useCallback((tx: Transaction) => {
    const half = Math.round(tx.amount_cents / 2);
    const rem = tx.amount_cents - half;
    setSplitAmounts([
      {
        amount: (half / 100).toFixed(2),
        category_id: tx.category_id ?? tx.ai_suggested_category_id ?? "cat-shopping",
        merchant_name: `${tx.merchant_name} (Part 1)`,
      },
      {
        amount: (rem / 100).toFixed(2),
        category_id: "cat-groceries",
        merchant_name: `${tx.merchant_name} (Part 2)`,
      },
    ]);
    setSplitModalOpen(true);
  }, []);

  const commitSplit = async () => {
    if (!focusedTx) return;
    const splits = splitAmounts.map((s) => ({
      amount_cents: Math.round(Number(s.amount) * 100),
      category_id: s.category_id || null,
      merchant_name: s.merchant_name,
      notes: focusedTx.notes,
      tag_ids: focusedTx.tag_ids,
    }));
    try {
      await trackLocalMutation(api.splitTransaction(focusedTx.id, splits));
      setSplitModalOpen(false);
      invalidateCache(["transactions:", ...ANALYTICS_CACHE_PREFIXES]);
      triggerRefresh();
      pushToast(`Split ${focusedTx.merchant_name} into ${splits.length} rows`, true);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to split transaction");
    }
  };

  const autoCategorizedIds = useMemo(
    () => transactions.filter((t) => !t.is_reviewed && Boolean(t.category_id)).map((t) => t.id),
    [transactions],
  );
  const needsCategoryCount = transactions.length - autoCategorizedIds.length;

  const handleBulkReview = async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const idSet = new Set(ids);
    const viewKey = activeViewKeyRef.current;
    const unreviewedAffected = transactions.filter((t) => idSet.has(t.id) && !t.is_reviewed).length;

    setSelectedIds(new Set());
    mutateVisibleList(
      (cur) =>
        filterMode === "triage"
          ? cur.filter((t) => !idSet.has(t.id))
          : cur.map((t) => (idSet.has(t.id) ? { ...t, is_reviewed: true } : t)),
      viewKey,
    );
    if (unreviewedAffected > 0) adjustUnreviewedCount(-unreviewedAffected);
    pushToast(`Marked ${ids.length} transactions reviewed`, true);

    try {
      await trackLocalMutation(api.bulkUpdateTransactions(ids, { is_reviewed: true }));
    } catch (err) {
      invalidateCache(["transactions:", ...ANALYTICS_CACHE_PREFIXES]);
      triggerRefresh();
      pushToast(err instanceof Error ? err.message : "Failed to review selected transactions");
    }
  };

  const handleApproveCategorized = async () => {
    if (autoCategorizedIds.length === 0) return;
    const ids = [...autoCategorizedIds];
    const idSet = new Set(ids);
    const viewKey = activeViewKeyRef.current;

    setSelectedIds(new Set());
    mutateVisibleList(
      (cur) =>
        filterMode === "triage"
          ? cur.filter((t) => !idSet.has(t.id))
          : cur.map((t) => (idSet.has(t.id) ? { ...t, is_reviewed: true } : t)),
      viewKey,
    );
    adjustUnreviewedCount(-ids.length);
    pushToast(`Approved ${ids.length} auto-categorized transactions`, true);

    try {
      await trackLocalMutation(api.bulkUpdateTransactions(ids, { is_reviewed: true }));
    } catch (err) {
      invalidateCache(["transactions:", ...ANALYTICS_CACHE_PREFIXES]);
      triggerRefresh();
      pushToast(err instanceof Error ? err.message : "Failed to approve categorized transactions");
    }
  };

  const handleAutoCategorize = async () => {
    if (categorizing) return;
    setCategorizing(true);
    try {
      const res = await api.categorizeTransactions({
        recategorize_suggested: true,
        detect_transfers: true,
      });
      invalidateCache(["transactions:", "accounts", "categories", ...ANALYTICS_CACHE_PREFIXES]);
      triggerRefresh();
      const autoApplied =
        res.transfer_pairs_linked * 2 +
        res.rule_matched +
        res.history_matched +
        res.deterministic_categorized +
        res.ai_auto_applied;
      if (autoApplied > 0 || res.ai_suggested > 0) {
        const parts: string[] = [];
        if (autoApplied > 0) parts.push(`${autoApplied} categorized`);
        if (res.ai_suggested > 0) parts.push(`${res.ai_suggested} suggested`);
        if (res.transfer_pairs_linked > 0) parts.push(`${res.transfer_pairs_linked} transfer pairs linked`);
        pushToast(`Auto-categorize finished: ${parts.join(" · ")}`);
      } else {
        pushToast("Auto-categorize finished — no additional matches found");
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Auto-categorize failed");
    } finally {
      setCategorizing(false);
    }
  };

  const handleApplySimilar = async (saveRule: boolean) => {
    if (!similarPrompt || applyingSimilar) return;
    setApplyingSimilar(true);
    const prompt = similarPrompt;
    const idSet = new Set(prompt.matchingIds);
    const viewKey = activeViewKeyRef.current;

    try {
      if (prompt.kind === "category") {
        const count = await trackLocalMutation(
          api.bulkUpdateTransactions(prompt.matchingIds, {
            category_id: prompt.categoryId,
          }),
        );
        mutateVisibleList(
          (cur) =>
            cur.map((t) =>
              idSet.has(t.id)
                ? {
                    ...t,
                    category_id: prompt.categoryId,
                    user_locked_category: Boolean(prompt.categoryId),
                  }
                : t,
            ),
          viewKey,
        );
        setSimilarPrompt(null);

        if (saveRule) {
          try {
            await api.createRule({
              name: `${prompt.merchantName} -> ${prompt.categoryName}`,
              priority: 45,
              is_enabled: true,
              conditions: {
                merchant_contains: prompt.merchantName,
                direction: prompt.direction,
              },
              actions: {
                set_category_id: prompt.categoryId,
                mark_reviewed: true,
              },
              stop_processing: true,
            });
            invalidateCache(CACHE_KEYS.rules);
            pushToast(
              `Applied "${prompt.categoryName}" to ${count} matching transactions & saved rule`,
              true,
            );
          } catch (ruleErr) {
            pushToast(
              `Applied "${prompt.categoryName}" to ${count} transactions, but failed to save rule: ${
                ruleErr instanceof Error ? ruleErr.message : "unknown error"
              }`,
              true,
            );
          }
        } else {
          pushToast(`Applied "${prompt.categoryName}" to ${count} matching transactions`, true);
        }
      } else {
        const count = await trackLocalMutation(
          api.bulkUpdateTransactions(prompt.matchingIds, {
            merchant_name: prompt.toMerchant,
          }),
        );
        mutateVisibleList(
          (cur) =>
            cur.map((t) => (idSet.has(t.id) ? { ...t, merchant_name: prompt.toMerchant } : t)),
          viewKey,
        );
        setSimilarPrompt(null);

        if (saveRule) {
          try {
            await api.createRule({
              name: `Rename ${prompt.fromMerchant} -> ${prompt.toMerchant}`,
              priority: 45,
              is_enabled: true,
              conditions: {
                merchant_contains: prompt.fromMerchant,
                direction: prompt.direction,
              },
              actions: {
                rename_merchant: prompt.toMerchant,
              },
              stop_processing: true,
            });
            invalidateCache(CACHE_KEYS.rules);
            pushToast(
              `Renamed ${count} matching transactions to "${prompt.toMerchant}" & saved rule`,
              true,
            );
          } catch (ruleErr) {
            pushToast(
              `Renamed ${count} transactions to "${prompt.toMerchant}", but failed to save rule: ${
                ruleErr instanceof Error ? ruleErr.message : "unknown error"
              }`,
              true,
            );
          }
        } else {
          pushToast(`Renamed ${count} matching transactions to "${prompt.toMerchant}"`, true);
        }
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to apply bulk update");
    } finally {
      setApplyingSimilar(false);
    }
  };

  const createRuleFor = async (tx: Transaction) => {
    const catId = tx.category_id ?? tx.ai_suggested_category_id ?? "cat-shopping";
    try {
      await api.createRule({
        name: `${tx.merchant_name} -> ${catById.get(catId)?.name ?? "Category"}`,
        priority: 45,
        is_enabled: true,
        conditions: {
          merchant_contains: tx.merchant_name,
          direction: tx.amount_cents < 0 ? "outflow" : "inflow",
        },
        actions: {
          set_category_id: catId,
          mark_reviewed: true,
        },
        stop_processing: true,
      });
      const applied = await api.applyRules();
      invalidateCache(["transactions:", CACHE_KEYS.rules, ...ANALYTICS_CACHE_PREFIXES]);
      setSimilarPrompt(null);
      triggerRefresh();
      pushToast(
        applied.updated_count > 0
          ? `Saved rule for "${tx.merchant_name}" · updated ${applied.updated_count} matching ${applied.updated_count === 1 ? "transaction" : "transactions"}`
          : `Saved deterministic rule for "${tx.merchant_name}"`,
        applied.updated_count > 0,
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to create rule");
    }
  };

  const toggleQuickFilter = (token: string) => {
    const parts = search.trim().split(/\s+/).filter(Boolean);
    const has = parts.some((p) => p.toLowerCase() === token.toLowerCase());
    let nextQuery: string;
    if (has) {
      nextQuery = parts.filter((p) => p.toLowerCase() !== token.toLowerCase()).join(" ");
    } else {
      if (token === "is:transfer" && filterMode === "triage") {
        setFilterMode("all");
      }
      nextQuery = [...parts, token].join(" ");
    }
    setSearch(nextQuery);
    setEffectiveSearch(nextQuery);
  };

  // Keyboard-first triage shortcuts: J/K, ↑/↓, V, A, C, T, S, X, /
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "Escape") {
        setTagPickerOpen(false);
        setSplitModalOpen(false);
        setSelectedIds((prev) => (prev.size > 0 ? new Set() : prev));
        return;
      }

      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (transactions.length === 0) return;

      const key = e.key.toLowerCase();
      if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const nextIdx = Math.min(transactions.length - 1, focusedIndex + 1);
        setFocusedIndex(nextIdx);
        setExpandedId(transactions[nextIdx]?.id ?? null);
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        const nextIdx = Math.max(0, focusedIndex - 1);
        setFocusedIndex(nextIdx);
        setExpandedId(transactions[nextIdx]?.id ?? null);
      } else if (e.key === "Enter" && focusedTx) {
        e.preventDefault();
        setExpandedId((cur) => (cur === focusedTx.id ? null : focusedTx.id));
      } else if (key === "v" && focusedTx) {
        e.preventDefault();
        void markReviewed(focusedTx);
      } else if (key === "c" && focusedTx) {
        e.preventDefault();
        setExpandedId(focusedTx.id);
        window.setTimeout(() => categorySelectRef.current?.focus(), 0);
      } else if (key === "t" && focusedTx) {
        e.preventDefault();
        setExpandedId(focusedTx.id);
        setTagPickerOpen((o) => !o);
      } else if (key === "s" && focusedTx) {
        e.preventDefault();
        openSplitFor(focusedTx);
      } else if (key === "x" && focusedTx) {
        e.preventDefault();
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(focusedTx.id)) next.delete(focusedTx.id);
          else next.add(focusedTx.id);
          return next;
        });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [transactions, focusedIndex, focusedTx, markReviewed, openSplitFor]);

  const isEmptyVault = loaded && accounts.length === 0 && !search.trim();
  const canSeedSample = demoMode || currentUser?.role === "admin";

  return (
    <div className="triage-layout">
      <div className="triage-main">
        {/* Toolbar */}
        <div className="triage-toolbar">
          <div className="segmented" role="tablist" aria-label="Ledger filter">
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === "triage"}
              className={`segmented-btn ${filterMode === "triage" ? "active" : ""}`}
              onClick={() => setFilterMode("triage")}
            >
              Triage Inbox
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === "all"}
              className={`segmented-btn ${filterMode === "all" ? "active" : ""}`}
              onClick={() => setFilterMode("all")}
            >
              All Transactions
            </button>
          </div>

          <div style={{ position: "relative", flex: 1, minWidth: 200 }}>
            <input
              ref={searchInputRef}
              type="text"
              className="input"
              style={{ width: "100%", paddingLeft: 10 }}
              placeholder="Search or filter: amount:>50 category:dining is:unreviewed"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {selectedIds.size > 0 && (() => {
            const selectedTotalCents = transactions
              .filter((t) => selectedIds.has(t.id))
              .reduce((sum, t) => sum + t.amount_cents, 0);
            return (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleBulkReview()}>
                <Icon name="check" size={12} /> Review {selectedIds.size} selected ·{" "}
                <MoneyCell cents={selectedTotalCents} />
              </button>
            );
          })()}

          {/* Quick Filter Chips */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", width: "100%" }}>
            {QUICK_FILTER_CHIPS.map((chip) => {
              const active = search
                .trim()
                .toLowerCase()
                .split(/\s+/)
                .includes(chip.token.toLowerCase());
              return (
                <button
                  key={chip.token}
                  type="button"
                  className={`filter-chip ${active ? "active" : ""}`}
                  aria-pressed={active}
                  onClick={() => toggleQuickFilter(chip.token)}
                >
                  {chip.label}
                </button>
              );
            })}
            {search.trim() && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setSearch("");
                  setEffectiveSearch("");
                }}
                style={{ fontSize: 11, padding: "2px 7px" }}
              >
                Clear
              </button>
            )}
          </div>

          {similarPrompt && (
            <div className="triage-similar-bar" role="status" data-testid="similar-tx-banner">
              <span>
                <Icon name="sparkles" size={12} />{" "}
                {similarPrompt.kind === "category" ? (
                  <>
                    Found <strong className="tabular-nums">{similarPrompt.matchingIds.length}</strong>{" "}
                    other <strong>{similarPrompt.merchantName}</strong>{" "}
                    {similarPrompt.matchingIds.length === 1 ? "transaction" : "transactions"}.
                  </>
                ) : (
                  <>
                    Found <strong className="tabular-nums">{similarPrompt.matchingIds.length}</strong>{" "}
                    other <strong>{similarPrompt.fromMerchant}</strong>{" "}
                    {similarPrompt.matchingIds.length === 1 ? "transaction" : "transactions"}.
                  </>
                )}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-testid="similar-tx-apply-btn"
                  disabled={applyingSimilar}
                  onClick={() => void handleApplySimilar(false)}
                >
                  {similarPrompt.kind === "category"
                    ? `Apply "${similarPrompt.categoryName}" to all ${similarPrompt.matchingIds.length}`
                    : `Rename all ${similarPrompt.matchingIds.length} to "${similarPrompt.toMerchant}"`}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="similar-tx-apply-rule-btn"
                  disabled={applyingSimilar}
                  onClick={() => void handleApplySimilar(true)}
                >
                  {similarPrompt.kind === "category" ? "Apply & save rule" : "Rename & save rule"}
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  aria-label="Dismiss similar transactions suggestion"
                  onClick={() => setSimilarPrompt(null)}
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            </div>
          )}

          {filterMode === "triage" && transactions.length > 0 && (
            <div className="triage-summary-bar" data-testid="triage-summary-bar">
              <span>
                <strong className="tabular-nums">{transactions.length}</strong> unreviewed
                {autoCategorizedIds.length > 0 && (
                  <>
                    {" · "}
                    <span className="tabular-nums">{autoCategorizedIds.length}</span> already categorized
                  </>
                )}
                {needsCategoryCount > 0 && (
                  <>
                    {" · "}
                    <span className="tabular-nums">{needsCategoryCount}</span> need a category
                  </>
                )}
                {" · "}Rules with “Mark reviewed” skip this inbox.
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                {needsCategoryCount > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="auto-categorize-btn"
                    disabled={categorizing}
                    onClick={() => void handleAutoCategorize()}
                  >
                    <Icon name="sparkles" size={12} />{" "}
                    {categorizing ? "Categorizing..." : `Auto-categorize (${needsCategoryCount})`}
                  </button>
                )}
                {autoCategorizedIds.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleApproveCategorized()}
                  >
                    <Icon name="check" size={12} /> Approve {autoCategorizedIds.length} categorized
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Transaction Rows with Sticky Column Header */}
        <div className="triage-list" role="listbox" aria-label="Transactions list">
          {transactions.length > 0 && (
            <div className="tx-header-row" aria-hidden="true">
              <span />
              <span className="tx-row-hide-sm">Date</span>
              <span>Merchant</span>
              <span className="tx-row-hide-sm">Category</span>
              <span className="tx-row-hide-sm">Account</span>
              <span style={{ textAlign: "right" }}>Amount</span>
              <span className="tx-row-hide-sm" />
            </div>
          )}

          {(() => {
            const dailyTotals = new Map<string, number>();
            for (const item of transactions) {
              if (!item.is_transfer) {
                dailyTotals.set(
                  item.posted_date,
                  (dailyTotals.get(item.posted_date) ?? 0) + item.amount_cents,
                );
              }
            }
            return transactions.map((tx, idx) => {
              const showDateHeader = idx === 0 || transactions[idx - 1].posted_date !== tx.posted_date;
              const dayTotalCents = dailyTotals.get(tx.posted_date) ?? 0;
              const isFocused = idx === focusedIndex;
              const isChecked = selectedIds.has(tx.id);
              const isExpanded = expandedId === tx.id;
              const cat = catById.get(tx.category_id ?? "") ?? null;
              const suggested = catById.get(tx.ai_suggested_category_id ?? "") ?? null;
              const acct = acctById.get(tx.account_id);
              const txAiScores = tx.ai_scores
                ? Object.entries(tx.ai_scores).sort((a, b) => b[1] - a[1])
                : [];
              const scoreByName = new Map(txAiScores);

              return (
                <React.Fragment key={tx.id}>
                  {showDateHeader && (
                    <div className="tx-date-header" aria-hidden="true">
                      <span>{formatTxDateGroup(tx.posted_date)}</span>
                      {dayTotalCents !== 0 && (
                        <span className="tabular-nums tx-date-subtotal">
                          <MoneyCell cents={dayTotalCents} showSign={dayTotalCents > 0} />
                        </span>
                      )}
                    </div>
                  )}
                  <div className={`tx-item ${isExpanded ? "expanded" : ""}`}>
                <div
                  ref={(el) => {
                    if (el) rowRefs.current.set(idx, el);
                    else rowRefs.current.delete(idx);
                  }}
                  role="option"
                  aria-selected={isFocused}
                  aria-expanded={isExpanded}
                  data-testid={`tx-row-${idx}`}
                  data-focused={isFocused ? "true" : "false"}
                  className={`tx-row ${isFocused ? "focused" : ""} ${!tx.is_reviewed ? "unreviewed" : ""}`}
                  onClick={() => {
                    setFocusedIndex(idx);
                    setExpandedId((cur) => (cur === tx.id ? null : tx.id));
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => {
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(tx.id)) next.delete(tx.id);
                        else next.add(tx.id);
                        return next;
                      });
                    }}
                    onClick={(e) => e.stopPropagation()}
                    aria-label={`Select ${tx.merchant_name}`}
                  />

                  <span className="tabular-nums tx-row-hide-sm" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    {tx.posted_date}
                  </span>

                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span className="tx-merchant-text">{tx.merchant_name}</span>
                      {tx.is_pending && (
                        <span className="badge badge-cloud" style={{ fontSize: 10, padding: "0 5px" }}>
                          Pending
                        </span>
                      )}
                      {tx.notes && !isExpanded && (
                        <span className="tx-note-dot" title={tx.notes} aria-label="Has note" />
                      )}
                      {!isExpanded &&
                        tx.tag_ids.slice(0, 2).map((tid) => {
                          const tg = tagById.get(tid);
                          return tg ? (
                            <span key={tid} className="badge chip-shared" style={{ fontSize: 10, padding: "0 5px" }}>
                              {tg.name}
                            </span>
                          ) : null;
                        })}
                    </div>
                    <div className="mono tx-raw-sub">{tx.raw_name}</div>
                  </div>

                  <div className="tx-cell-cat tx-row-hide-sm">
                    {cat ? (
                      <span className="badge chip-shared">
                        <span
                          className="tx-cat-dot"
                          style={{ background: cat.color || "var(--green)" }}
                          aria-hidden="true"
                        />
                        {cat.name}
                      </span>
                    ) : suggested ? (
                      <span className="badge badge-local" title="AI suggestion">
                        <Icon name="sparkles" size={10} /> {suggested.name}
                      </span>
                    ) : (
                      <span className="badge" style={{ color: "var(--text-muted)" }}>
                        Uncategorized
                      </span>
                    )}
                    {tx.ai_confidence != null && !tx.user_locked_category && (
                      <span className="tabular-nums" style={{ fontSize: 10, color: "var(--text-muted)" }}>
                        {Math.round(tx.ai_confidence * 100)}%
                      </span>
                    )}
                  </div>

                  <div className="tx-cell-acct tx-row-hide-sm">
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {acct?.name ?? "Account"}
                    </span>
                    {acct?.visibility === "private" && (
                      <span className="badge chip-private" style={{ fontSize: 9, padding: "0 4px" }}>
                        Private
                      </span>
                    )}
                  </div>

                  <div style={{ textAlign: "right", fontWeight: 500 }}>
                    <MoneyCell cents={tx.amount_cents} colorize showSign={tx.amount_cents > 0} />
                  </div>

                  <button
                    type="button"
                    className={`btn btn-icon tx-row-hide-sm ${tx.is_reviewed ? "btn-ghost" : ""}`}
                    title={tx.is_reviewed ? "Reviewed" : "Review & Lock (V)"}
                    onClick={(e) => {
                      e.stopPropagation();
                      void markReviewed(tx);
                    }}
                  >
                    <Icon name="check" size={13} />
                  </button>
                </div>

                {/* Inline Accordion Pop-Down Drawer */}
                {isExpanded && (
                  <div className="tx-drawer" onClick={(e) => e.stopPropagation()}>
                    <div className="tx-drawer-grid">
                      <label className="tx-drawer-field">
                        <span className="section-label">Merchant</span>
                        <input
                          type="text"
                          className="input tx-drawer-input"
                          value={editMerchant}
                          onChange={(e) => setEditMerchant(e.target.value)}
                          onBlur={() => void commitInlineMerchant(tx)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.currentTarget.blur();
                            } else if (e.key === "Escape") {
                              setEditMerchant(tx.merchant_name);
                              e.currentTarget.blur();
                            }
                          }}
                          aria-label="Edit merchant name"
                        />
                      </label>

                      <label className="tx-drawer-field">
                        <span className="section-label">Category</span>
                        <select
                          ref={isFocused ? categorySelectRef : undefined}
                          className="select tx-drawer-input"
                          value={tx.category_id ?? ""}
                          aria-label="Category"
                          onChange={(e) => void assignCategory(tx, e.target.value || null)}
                        >
                          <option value="">
                            {suggested
                              ? `Suggested: ${suggested.name}${tx.ai_confidence != null ? ` (${Math.round(tx.ai_confidence * 100)}%)` : ""}`
                              : "Uncategorized"}
                          </option>
                          {categories.map((c) => {
                            const score = scoreByName.get(c.name);
                            return (
                              <option key={c.id} value={c.id}>
                                {c.name}
                                {score != null ? ` (AI ${Math.round(score * 100)}%)` : ""}
                              </option>
                            );
                          })}
                        </select>
                      </label>

                      <label className="tx-drawer-field">
                        <span className="section-label">Notes</span>
                        <input
                          type="text"
                          className="input tx-drawer-input"
                          placeholder="Add memo…"
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          onBlur={() => void commitInlineNotes(tx)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.currentTarget.blur();
                            }
                          }}
                          aria-label="Transaction note"
                        />
                      </label>
                    </div>

                    {(txAiScores.length > 0 || suggested) && (
                      <div className="tx-ai-bars" data-testid="ai-breakdown">
                        <div className="tx-ai-bars-head">
                          <span className="section-label">AI Classification</span>
                          <PrivacyBadge scope={tx.ai_privacy_scope ?? "on_this_host"} />
                        </div>
                        {txAiScores.slice(0, 3).map(([label, score], i) => (
                          <div key={label} className="tx-ai-bar-row">
                            <span className="tx-ai-bar-label">{label}</span>
                            <div className="prob-bar-track">
                              <div
                                className="prob-bar-fill"
                                style={{
                                  width: `${Math.round(score * 100)}%`,
                                  opacity: i === 0 ? 1 : 0.45,
                                }}
                              />
                            </div>
                            <span className="tabular-nums tx-ai-bar-pct">{Math.round(score * 100)}%</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="tx-drawer-actions">
                      <div className="tx-drawer-left">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void markReviewed(tx)}
                        >
                          <Icon name="check" size={12} /> {tx.is_reviewed ? "Unreview" : "Review"}{" "}
                          <KeyboardHint keys="V" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => openSplitFor(tx)}
                        >
                          <Icon name="split" size={12} /> Split <KeyboardHint keys="S" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setTagPickerOpen((o) => !o)}
                        >
                          <Icon name="tag" size={12} /> + Tag <KeyboardHint keys="T" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void createRuleFor(tx)}
                        >
                          Create Rule
                        </button>
                        {tx.tag_ids.map((tid) => {
                          const tg = tagById.get(tid);
                          return tg ? (
                            <button
                              key={tid}
                              type="button"
                              className="badge chip-shared tx-tag-pill"
                              title={`Remove ${tg.name}`}
                              onClick={() => void toggleTag(tx, tid)}
                            >
                              {tg.name} ×
                            </button>
                          ) : null;
                        })}
                      </div>

                      <div className="tx-drawer-right">
                        <span className="mono tabular-nums tx-ai-meta">
                          {tx.ai_provider_id ?? "local-clef"} · {tx.ai_latency_ms ?? 14}ms
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => void handleDeleteTx(tx)}
                        >
                          <Icon name="trash" size={12} /> Delete Transaction
                        </button>
                      </div>
                    </div>

                    {tagPickerOpen && (
                      <div className="tx-tag-picker">
                        {tags.map((tg) => {
                          const active = tx.tag_ids.includes(tg.id);
                          return (
                            <button
                              key={tg.id}
                              type="button"
                              className={`filter-chip ${active ? "active" : ""}`}
                              onClick={() => void toggleTag(tx, tg.id)}
                            >
                              {active ? "✓ " : "+ "}
                              {tg.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
                  </div>
                </React.Fragment>
              );
            });
          })()}

          {loaded && transactions.length === 0 && (
            <div style={{ padding: 24 }}>
              {isEmptyVault ? (
                <div className="empty-state" data-testid="triage-empty-vault">
                  <div className="empty-state-icon">
                    <Icon name="inbox" size={18} />
                  </div>
                  <div className="empty-state-title">No transactions yet</div>
                  <div className="empty-state-desc">
                    Load the reversible 12-month sample dataset, log a manual transaction, or import a Monarch/bank CSV to start triaging.
                  </div>
                  <div className="empty-state-actions">
                    {canSeedSample && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void loadSampleData()}
                        disabled={sandboxBusy}
                      >
                        <Icon name="database" size={12} />
                        {sandboxBusy ? "Seeding..." : "Load 12-Month Sample Data"}
                      </button>
                    )}
                    <button type="button" className="btn btn-sm" onClick={() => setNewTxModalOpen(true)}>
                      <Icon name="plus" size={12} /> Add Transaction
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRoute("import")}>
                      <Icon name="import" size={12} /> Import CSV
                    </button>
                  </div>
                </div>
              ) : search.trim() ? (
                <div className="empty-state">
                  <div className="empty-state-icon">
                    <Icon name="search" size={16} />
                  </div>
                  <div className="empty-state-title">No matching transactions</div>
                  <div className="empty-state-desc">
                    No rows matched <code>{search.trim()}</code> in{" "}
                    {filterMode === "triage" ? "Triage Inbox" : "All Transactions"}.
                  </div>
                  <div className="empty-state-actions">
                    <button type="button" className="btn btn-sm" onClick={() => setSearch("")}>
                      Clear Filter
                    </button>
                    {filterMode === "triage" && (
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFilterMode("all")}>
                        Search All Transactions
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="empty-state" data-testid="triage-inbox-zero">
                  <div className="empty-state-icon" style={{ background: "var(--green-soft)", color: "var(--green)" }}>
                    <Icon name="check" size={18} />
                  </div>
                  <div className="empty-state-title">Inbox Zero — All transactions reviewed</div>
                  <div className="empty-state-desc">
                    Press <KeyboardHint keys="Z" /> to undo your last review or switch to All Transactions.
                  </div>
                  <div className="empty-state-actions">
                    <button type="button" className="btn btn-sm" onClick={() => setFilterMode("all")}>
                      View All Transactions
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Floating Bottom Glass Shortcut Bar (Desktop) */}
      <div className="shortcut-bar" aria-label="Triage keyboard shortcuts">
        <span>
          <KeyboardHint keys="J/K" /> navigate
        </span>
        <span>·</span>
        <span>
          <KeyboardHint keys="V" /> review
        </span>
        <span>·</span>
        <span>
          <KeyboardHint keys="C" /> category
        </span>
        <span>·</span>
        <span>
          <KeyboardHint keys="S" /> split
        </span>
        <span>·</span>
        <span>
          <KeyboardHint keys="Z" /> undo
        </span>
        <span>·</span>
        <span>
          <KeyboardHint keys="⌘K" /> commands
        </span>
      </div>

      {/* Split Modal (S) */}
      {splitModalOpen && focusedTx && (
        <div
          className="overlay-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Split Transaction"
          onClick={() => setSplitModalOpen(false)}
        >
          <div className="glass-panel" style={{ padding: 18 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <h2 className="card-title">Split {focusedTx.merchant_name}</h2>
              <MoneyCell cents={focusedTx.amount_cents} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {splitAmounts.map((sp, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 140px 100px", gap: 8 }}>
                  <input
                    type="text"
                    className="input"
                    value={sp.merchant_name}
                    onChange={(e) =>
                      setSplitAmounts((prev) =>
                        prev.map((row, idx) => (idx === i ? { ...row, merchant_name: e.target.value } : row)),
                      )
                    }
                  />
                  <select
                    className="select"
                    value={sp.category_id}
                    onChange={(e) =>
                      setSplitAmounts((prev) =>
                        prev.map((row, idx) => (idx === i ? { ...row, category_id: e.target.value } : row)),
                      )
                    }
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    className="input tabular-nums"
                    value={sp.amount}
                    onChange={(e) =>
                      setSplitAmounts((prev) =>
                        prev.map((row, idx) => (idx === i ? { ...row, amount: e.target.value } : row)),
                      )
                    }
                  />
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
              <button type="button" className="btn" onClick={() => setSplitModalOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void commitSplit()}>
                Apply Split
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
