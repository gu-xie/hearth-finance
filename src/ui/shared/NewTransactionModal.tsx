import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../contracts/api";
import type { Account, Category } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "./Icon";
import { formatCents } from "./MoneyCell";

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export const NewTransactionModal: React.FC = () => {
  const {
    newTxModalOpen,
    setNewTxModalOpen,
    triggerRefresh,
    pushToast,
    openManualAccountModal,
  } = useApp();

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(false);

  const [direction, setDirection] = useState<"outflow" | "inflow">("outflow");
  const [accountId, setAccountId] = useState("");
  const [postedDate, setPostedDate] = useState(getTodayIso);
  const [merchantName, setMerchantName] = useState("");
  const [amountStr, setAmountStr] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [notes, setNotes] = useState("");
  const [isReviewed, setIsReviewed] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!newTxModalOpen) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPostedDate(getTodayIso());
    (async () => {
      try {
        const [accts, cats] = await Promise.all([api.getAccounts(), api.getCategories()]);
        if (cancelled) return;
        const active = accts.filter((a) => !a.is_hidden);
        setAccounts(active);
        setCategories(cats);
        setAccountId((prev) => (prev && active.some((a) => a.id === prev) ? prev : active[0]?.id ?? ""));
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load accounts");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [newTxModalOpen]);

  const groupedCategories = useMemo(() => {
    const groups = new Map<string, Category[]>();
    for (const c of categories) {
      if (c.is_transfer) continue;
      const list = groups.get(c.group_name) ?? [];
      list.push(c);
      groups.set(c.group_name, list);
    }
    return Array.from(groups.entries());
  }, [categories]);

  if (!newTxModalOpen) return null;

  const closeModal = () => {
    setNewTxModalOpen(false);
    setMerchantName("");
    setAmountStr("");
    setCategoryId("");
    setNotes("");
    setDirection("outflow");
    setIsReviewed(true);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedMerchant = merchantName.trim();
    if (!trimmedMerchant) {
      setError("Merchant name is required.");
      return;
    }
    if (!accountId) {
      setError("Please select an account.");
      return;
    }
    const parsed = Number.parseFloat(amountStr.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError("Enter a valid amount greater than $0.00.");
      return;
    }

    const absCents = Math.round(Math.abs(parsed) * 100);
    const amount_cents = direction === "outflow" ? -absCents : absCents;

    setSubmitting(true);
    try {
      await api.createTransaction({
        account_id: accountId,
        posted_date: postedDate || getTodayIso(),
        amount_cents,
        merchant_name: trimmedMerchant,
        category_id: categoryId || null,
        notes: notes.trim(),
        is_reviewed: isReviewed,
      });
      closeModal();
      triggerRefresh();
      pushToast(`Added ${trimmedMerchant} (${formatCents(amount_cents, { showSign: true })})`, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create transaction");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="overlay-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="New Transaction"
      onClick={closeModal}
    >
      <div
        className="glass-panel"
        style={{ padding: 18, maxWidth: 460, maxHeight: "88vh", overflowY: "auto" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="card-header" style={{ marginBottom: 14 }}>
          <div>
            <h2 className="card-title">New Manual Transaction</h2>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
              Stored encrypted in SQLCipher · Undoable with Z
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={closeModal}
            aria-label="Close new transaction modal"
          >
            <Icon name="x" size={14} />
          </button>
        </div>

        {error && (
          <div className="auth-alert" role="alert" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        {!loading && accounts.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              <Icon name="accounts" size={18} />
            </div>
            <div className="empty-state-title">Add an account first</div>
            <div className="empty-state-desc">
              Create a manual account or connect a read-only bank feed before logging transactions.
            </div>
            <div className="empty-state-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  closeModal();
                  openManualAccountModal();
                }}
              >
                <Icon name="plus" size={12} /> Add Manual Account
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <span className="section-label">Direction</span>
              <div className="segmented" role="group" aria-label="Transaction direction">
                <button
                  type="button"
                  className={`segmented-btn ${direction === "outflow" ? "active" : ""}`}
                  onClick={() => setDirection("outflow")}
                >
                  Outflow (−)
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${direction === "inflow" ? "active" : ""}`}
                  onClick={() => setDirection("inflow")}
                >
                  Inflow (+)
                </button>
              </div>
            </div>

            <div className="grid-2" style={{ gap: 10 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Account</span>
                <select
                  className="select"
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  required
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.institution_name})
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Date</span>
                <input
                  type="date"
                  className="input tabular-nums"
                  value={postedDate}
                  onChange={(e) => setPostedDate(e.target.value)}
                  required
                />
              </label>
            </div>

            <div className="grid-2" style={{ gap: 10 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Merchant</span>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g., Farmers Market"
                  value={merchantName}
                  onChange={(e) => setMerchantName(e.target.value)}
                  autoFocus
                  required
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Amount (USD)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="input tabular-nums"
                  placeholder="42.50"
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  required
                />
              </label>
            </div>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span className="section-label">Category</span>
              <select
                className="select"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <option value="">Uncategorized</option>
                {groupedCategories.map(([group, cats]) => (
                  <optgroup key={group} label={group}>
                    {cats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span className="section-label">Notes (Optional)</span>
              <input
                type="text"
                className="input"
                placeholder="Receipt memo or split context..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12,
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={isReviewed}
                onChange={(e) => setIsReviewed(e.target.checked)}
              />
              <span>Mark as reviewed immediately</span>
            </label>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button type="button" className="btn" onClick={closeModal}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? "Adding..." : "Add Transaction"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
