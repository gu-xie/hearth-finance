import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../contracts/api";
import type { Account, Category, Tag, Transaction } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";
import { KeyboardHint } from "../shared/KeyboardHint";
import { MoneyCell } from "../shared/MoneyCell";
import { PrivacyBadge } from "../shared/PrivacyBadge";

export const TransactionsPage: React.FC = () => {
  const {
    refreshTick,
    triggerRefresh,
    pushToast,
    transactionSearchSeed,
    consumeTransactionSearchSeed,
  } = useApp();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);

  const [filterMode, setFilterMode] = useState<"triage" | "all">(() =>
    transactionSearchSeed ? transactionSearchSeed.mode : "triage",
  );
  const [search, setSearch] = useState(() => transactionSearchSeed?.query ?? "");
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!transactionSearchSeed) return;
    setFilterMode(transactionSearchSeed.mode);
    setSearch(transactionSearchSeed.query);
    setFocusedIndex(0);
    consumeTransactionSearchSeed();
  }, [transactionSearchSeed, consumeTransactionSearchSeed]);

  // Inline popovers / modals
  const [catPickerOpen, setCatPickerOpen] = useState(false);
  const [catFilter, setCatFilter] = useState("");
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [splitAmounts, setSplitAmounts] = useState<Array<{ amount: string; category_id: string; merchant_name: string }>>([]);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = useCallback(async () => {
    const [txs, cats, accts, tgs] = await Promise.all([
      api.getTransactions({
        q: search.trim() || undefined,
        unreviewed_only: filterMode === "triage",
      }),
      api.getCategories(),
      api.getAccounts(),
      api.getTags(),
    ]);
    setTransactions(txs);
    setCategories(cats);
    setAccounts(accts);
    setTags(tgs);
    setFocusedIndex((idx) => (txs.length === 0 ? 0 : Math.min(idx, txs.length - 1)));
  }, [search, filterMode]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const acctById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  const focusedTx = transactions[focusedIndex] ?? null;

  const markReviewed = useCallback(
    async (tx: Transaction) => {
      const nextReviewed = !tx.is_reviewed;
      await api.updateTransaction(tx.id, {
        is_reviewed: nextReviewed,
        category_id: tx.category_id ?? tx.ai_suggested_category_id ?? null,
      });
      triggerRefresh();
      pushToast(
        nextReviewed ? `Reviewed ${tx.merchant_name}` : `Marked ${tx.merchant_name} unreviewed`,
        true,
      );
    },
    [pushToast, triggerRefresh],
  );

  const assignCategory = useCallback(
    async (tx: Transaction, categoryId: string) => {
      await api.updateTransaction(tx.id, {
        category_id: categoryId,
        user_locked_category: true,
      });
      setCatPickerOpen(false);
      setCatFilter("");
      triggerRefresh();
      const name = catById.get(categoryId)?.name ?? "Category";
      pushToast(`Categorized ${tx.merchant_name} -> ${name}`, true);
    },
    [catById, pushToast, triggerRefresh],
  );

  const toggleTag = useCallback(
    async (tx: Transaction, tagId: string) => {
      const has = tx.tag_ids.includes(tagId);
      const next = has ? tx.tag_ids.filter((id) => id !== tagId) : [...tx.tag_ids, tagId];
      await api.updateTransaction(tx.id, { tag_ids: next });
      triggerRefresh();
      pushToast(`Updated tags on ${tx.merchant_name}`, true);
    },
    [pushToast, triggerRefresh],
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
    await api.splitTransaction(focusedTx.id, splits);
    setSplitModalOpen(false);
    triggerRefresh();
    pushToast(`Split ${focusedTx.merchant_name} into ${splits.length} rows`, true);
  };

  const handleBulkReview = async () => {
    if (selectedIds.size === 0) return;
    const count = await api.bulkUpdateTransactions(Array.from(selectedIds), { is_reviewed: true });
    setSelectedIds(new Set());
    triggerRefresh();
    pushToast(`Marked ${count} transactions reviewed`, true);
  };

  const createRuleFromFocused = async () => {
    if (!focusedTx) return;
    const catId = focusedTx.category_id ?? focusedTx.ai_suggested_category_id ?? "cat-shopping";
    await api.createRule({
      name: `${focusedTx.merchant_name} -> ${catById.get(catId)?.name ?? "Category"}`,
      priority: 45,
      is_enabled: true,
      conditions: {
        merchant_contains: focusedTx.merchant_name,
        direction: focusedTx.amount_cents < 0 ? "outflow" : "inflow",
      },
      actions: {
        set_category_id: catId,
        mark_reviewed: true,
      },
      stop_processing: true,
    });
    triggerRefresh();
    pushToast(`Saved deterministic rule for "${focusedTx.merchant_name}"`);
  };

  // Keyboard-first triage shortcuts: J/K, ↑/↓, V, C, T, S, X, /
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
        setCatPickerOpen(false);
        setTagPickerOpen(false);
        setSplitModalOpen(false);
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
        setFocusedIndex((i) => Math.min(transactions.length - 1, i + 1));
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedIndex((i) => Math.max(0, i - 1));
      } else if (key === "v" && focusedTx) {
        e.preventDefault();
        void markReviewed(focusedTx);
      } else if (key === "c" && focusedTx) {
        e.preventDefault();
        setCatFilter("");
        setCatPickerOpen((o) => !o);
      } else if (key === "t" && focusedTx) {
        e.preventDefault();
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
  }, [transactions.length, focusedTx, markReviewed, openSplitFor]);

  const filteredCategories = useMemo(() => {
    const q = catFilter.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) => c.name.toLowerCase().includes(q) || c.group_name.toLowerCase().includes(q),
    );
  }, [categories, catFilter]);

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

          <div style={{ position: "relative", flex: 1, minWidth: 220 }}>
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

          {selectedIds.size > 0 && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleBulkReview()}>
              <Icon name="check" size={12} /> Review {selectedIds.size} selected
            </button>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-muted)" }}>
            <KeyboardHint keys="J/K" /> Move
            <KeyboardHint keys="V" /> Review
            <KeyboardHint keys="C" /> Category
            <KeyboardHint keys="S" /> Split
          </div>
        </div>

        {/* Transaction Rows */}
        <div className="triage-list" role="listbox" aria-label="Transactions list">
          {transactions.map((tx, idx) => {
            const isFocused = idx === focusedIndex;
            const isChecked = selectedIds.has(tx.id);
            const cat = catById.get(tx.category_id ?? "") ?? null;
            const suggested = catById.get(tx.ai_suggested_category_id ?? "") ?? null;
            const acct = acctById.get(tx.account_id);

            return (
              <div
                key={tx.id}
                role="option"
                aria-selected={isFocused}
                data-testid={`tx-row-${idx}`}
                data-focused={isFocused ? "true" : "false"}
                className={`tx-row ${isFocused ? "focused" : ""} ${!tx.is_reviewed ? "unreviewed" : ""}`}
                onClick={() => setFocusedIndex(idx)}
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
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {tx.merchant_name}
                    </span>
                    {tx.is_pending && (
                      <span className="badge badge-cloud" style={{ fontSize: 10, padding: "0 5px" }}>
                        Pending
                      </span>
                    )}
                    {tx.tag_ids.map((tid) => {
                      const tg = tagById.get(tid);
                      return tg ? (
                        <span key={tid} className="badge chip-shared" style={{ fontSize: 10, padding: "0 5px" }}>
                          {tg.name}
                        </span>
                      ) : null;
                    })}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {tx.raw_name}
                  </div>
                </div>

                <div className="tx-row-hide-sm" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  {cat ? (
                    <span className="badge chip-shared">{cat.name}</span>
                  ) : suggested ? (
                    <span className="badge badge-local" title="AI suggestion awaiting confirmation">
                      <Icon name="sparkles" size={10} /> {suggested.name}
                    </span>
                  ) : (
                    <span className="badge" style={{ color: "var(--text-muted)" }}>Uncategorized</span>
                  )}
                  {tx.ai_confidence != null && !tx.user_locked_category && (
                    <span className="tabular-nums" style={{ fontSize: 10, color: "var(--text-muted)" }}>
                      {Math.round(tx.ai_confidence * 100)}%
                    </span>
                  )}
                </div>

                <div className="tx-row-hide-sm" style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--text-muted)" }}>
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
                  className={`btn btn-icon ${tx.is_reviewed ? "btn-ghost" : ""}`}
                  title={tx.is_reviewed ? "Reviewed" : "Mark Reviewed (V)"}
                  onClick={(e) => {
                    e.stopPropagation();
                    void markReviewed(tx);
                  }}
                >
                  <Icon name="check" size={13} />
                </button>
              </div>
            );
          })}

          {transactions.length === 0 && (
            <div style={{ padding: 36, textAlign: "center", color: "var(--text-muted)" }}>
              <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-primary)", marginBottom: 4 }}>
                {filterMode === "triage" ? "Inbox Zero — All transactions reviewed" : "No matching transactions"}
              </div>
              <div style={{ fontSize: 12 }}>
                Press <KeyboardHint keys="Z" /> to undo or switch to All Transactions.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Inspector Drawer */}
      <aside className="triage-inspector" aria-label="Transaction Inspector">
        {focusedTx ? (
          <>
            <div>
              <div className="section-label">Selected Transaction</div>
              <div style={{ fontSize: 15, fontWeight: 600, marginTop: 4 }}>{focusedTx.merchant_name}</div>
              <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                {focusedTx.raw_name}
              </div>
              <div className="kpi-figure" style={{ marginTop: 8 }}>
                <MoneyCell cents={focusedTx.amount_cents} colorize showSign={focusedTx.amount_cents > 0} />
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                <span className="badge chip-shared">{focusedTx.posted_date}</span>
                {acctById.get(focusedTx.account_id)?.visibility === "private" ? (
                  <span className="badge chip-private">
                    <Icon name="lock" size={10} /> Private
                  </span>
                ) : (
                  <span className="badge chip-shared">
                    <Icon name="users" size={10} /> Shared
                  </span>
                )}
                {focusedTx.is_reviewed ? (
                  <span className="badge badge-local">Reviewed</span>
                ) : (
                  <span className="badge badge-cloud">Needs Review</span>
                )}
              </div>
            </div>

            {/* Quick Triage Actions */}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void markReviewed(focusedTx)}
              >
                <Icon name="check" size={12} /> {focusedTx.is_reviewed ? "Unreview" : "Review"} <KeyboardHint keys="V" />
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setCatFilter("");
                  setCatPickerOpen((o) => !o);
                }}
              >
                Category <KeyboardHint keys="C" />
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setTagPickerOpen((o) => !o)}>
                <Icon name="tag" size={12} /> Tag <KeyboardHint keys="T" />
              </button>
              <button type="button" className="btn btn-sm" onClick={() => openSplitFor(focusedTx)}>
                <Icon name="split" size={12} /> Split <KeyboardHint keys="S" />
              </button>
            </div>

            {/* Inline Category Picker */}
            {catPickerOpen && (
              <div className="card card-compact" style={{ background: "var(--bg-canvas)" }}>
                <div className="section-label" style={{ marginBottom: 6 }}>Assign Category</div>
                <input
                  type="text"
                  className="input"
                  style={{ width: "100%", marginBottom: 8 }}
                  placeholder="Type category name..."
                  value={catFilter}
                  onChange={(e) => setCatFilter(e.target.value)}
                  autoFocus
                />
                <div style={{ maxHeight: 160, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
                  {filteredCategories.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="cmd-item"
                      style={{ padding: "5px 8px", fontSize: 12 }}
                      onClick={() => void assignCategory(focusedTx, c.id)}
                    >
                      <span>{c.name}</span>
                      <span style={{ fontSize: 10, color: "var(--text-muted)" }}>{c.group_name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Inline Tag Picker */}
            {tagPickerOpen && (
              <div className="card card-compact" style={{ background: "var(--bg-canvas)" }}>
                <div className="section-label" style={{ marginBottom: 6 }}>Toggle Tags</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {tags.map((tg) => {
                    const active = focusedTx.tag_ids.includes(tg.id);
                    return (
                      <button
                        key={tg.id}
                        type="button"
                        className={`btn btn-sm ${active ? "btn-primary" : ""}`}
                        onClick={() => void toggleTag(focusedTx, tg.id)}
                      >
                        {tg.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* AI Decision Breakdown */}
            {focusedTx.ai_scores && (
              <div className="card card-compact" style={{ background: "var(--bg-canvas)" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 8 }}>
                  <span className="section-label">AI Decision Breakdown</span>
                  <PrivacyBadge scope={focusedTx.ai_privacy_scope ?? "on_this_host"} />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  {Object.entries(focusedTx.ai_scores).map(([label, score]) => (
                    <div key={label}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 3 }}>
                        <span>{label}</span>
                        <span className="tabular-nums mono" style={{ color: "var(--text-muted)" }}>
                          {Math.round(score * 100)}%
                        </span>
                      </div>
                      <div className="prob-bar-track">
                        <div className="prob-bar-fill" style={{ width: `${Math.round(score * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mono tabular-nums" style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 8 }}>
                  {focusedTx.ai_provider_id ?? "local-clef"} · {focusedTx.ai_latency_ms ?? 14}ms · human-in-the-loop
                </div>
              </div>
            )}

            {/* Deterministic Rule Suggestion */}
            <div className="card card-compact" style={{ background: "var(--bg-canvas)" }}>
              <div className="section-label" style={{ marginBottom: 4 }}>Deterministic Rule Suggestion</div>
              <p style={{ margin: "0 0 8px", fontSize: 12, color: "var(--text-secondary)" }}>
                Always categorize <strong>{focusedTx.merchant_name}</strong> as{" "}
                <strong>
                  {catById.get(focusedTx.category_id ?? focusedTx.ai_suggested_category_id ?? "")?.name ??
                    "Selected Category"}
                </strong>{" "}
                before AI runs.
              </p>
              <button type="button" className="btn btn-sm" onClick={() => void createRuleFromFocused()}>
                <Icon name="rules" size={12} /> Save Deterministic Rule
              </button>
            </div>
          </>
        ) : (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            Select a transaction to inspect AI scores, account visibility, and rule suggestions.
          </div>
        )}
      </aside>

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
