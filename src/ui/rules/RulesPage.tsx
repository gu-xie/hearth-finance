import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../contracts/api";
import type {
  AiStatus,
  Category,
  DraftRuleResponse,
  Rule,
  RuleConditions,
  RuleDirection,
  RuleDryRunResult,
} from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import {
  bumpDomainEpoch,
  CACHE_KEYS,
  getCached,
  getDomainEpoch,
  setCached,
} from "../../state/dataCache";
import { Icon } from "../shared/Icon";
import { formatCents, MoneyCell } from "../shared/MoneyCell";
import { PrivacyBadge } from "../shared/PrivacyBadge";

function formatRuleConditions(cond: RuleConditions): string {
  const parts: string[] = [];
  if (cond.merchant_contains) parts.push(`merchant ~ "${cond.merchant_contains}"`);
  if (cond.merchant_regex) parts.push(`merchant /${cond.merchant_regex}/`);
  if (cond.raw_name_contains) parts.push(`raw ~ "${cond.raw_name_contains}"`);
  if (cond.amount_min_cents != null && cond.amount_max_cents != null) {
    parts.push(`${formatCents(cond.amount_min_cents)}–${formatCents(cond.amount_max_cents)}`);
  } else if (cond.amount_min_cents != null) {
    parts.push(`>= ${formatCents(cond.amount_min_cents)}`);
  } else if (cond.amount_max_cents != null) {
    parts.push(`<= ${formatCents(cond.amount_max_cents)}`);
  }
  if (cond.direction && cond.direction !== "any") {
    parts.push(cond.direction);
  }
  return parts.length > 0 ? parts.join(" · ") : "Any transaction";
}

function parseOptionalDollarsToCents(val: string): number | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const num = Number.parseFloat(trimmed.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

export const RulesPage: React.FC = () => {
  const { refreshTick, triggerRefresh, pushToast } = useApp();
  const cachedRules = getCached<Rule[]>(CACHE_KEYS.rules);
  const cachedCategories = getCached<Category[]>(CACHE_KEYS.categories);
  const cachedAiStatus = getCached<AiStatus>(CACHE_KEYS.aiStatus);

  const [rules, setRules] = useState<Rule[]>(() => cachedRules ?? []);
  const [categories, setCategories] = useState<Category[]>(() => cachedCategories ?? []);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(() => cachedAiStatus ?? null);
  const [exampleMerchants, setExampleMerchants] = useState<string[]>([]);

  // Full deterministic rule builder state (clean empty default — P1-4)
  const [ruleName, setRuleName] = useState("");
  const [merchantContains, setMerchantContains] = useState("");
  const [rawNameContains, setRawNameContains] = useState("");
  const [amountMinStr, setAmountMinStr] = useState("");
  const [amountMaxStr, setAmountMaxStr] = useState("");
  const [direction, setDirection] = useState<RuleDirection>("outflow");
  const [renameMerchant, setRenameMerchant] = useState("");
  const [categoryId, setCategoryId] = useState(() => cachedCategories?.[0]?.id ?? "");
  const [markReviewed, setMarkReviewed] = useState(true);
  const [dryRun, setDryRun] = useState<RuleDryRunResult | null>(null);
  const [applyingAll, setApplyingAll] = useState(false);
  const [reordering, setReordering] = useState(false);

  // Plain-English AI Rule Drafter
  const [aiPrompt, setAiPrompt] = useState("");
  const [draftResult, setDraftResult] = useState<DraftRuleResponse | null>(null);
  const [drafting, setDrafting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const startEpoch = getDomainEpoch("rules");
    (async () => {
      try {
        const [rs, cats, ai, txs] = await Promise.all([
          api.getRules(),
          api.getCategories(),
          api.getAiStatus(),
          api.getTransactions(),
        ]);
        if (cancelled) return;
        if (getDomainEpoch("rules") === startEpoch) {
          setCached(CACHE_KEYS.rules, rs);
          setRules(rs);
        }
        setCached(CACHE_KEYS.categories, cats);
        setCached(CACHE_KEYS.aiStatus, ai);
        setCached(CACHE_KEYS.transactions("all", ""), txs);
        setCategories(cats);
        setAiStatus(ai);
        if (cats.length > 0) {
          setCategoryId((prev) => (prev && cats.some((c) => c.id === prev) ? prev : cats[0].id));
        }

        // Derive top distinct merchant examples from real ledger transactions
        const counts = new Map<string, number>();
        for (const tx of txs) {
          if (tx.is_transfer || !tx.merchant_name.trim()) continue;
          counts.set(tx.merchant_name, (counts.get(tx.merchant_name) ?? 0) + 1);
        }
        const top = Array.from(counts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([name]) => name);
        setExampleMerchants(top.length > 0 ? top : ["Whole Foods", "Blue Bottle", "Netflix"]);
      } catch (err) {
        if (!cancelled) {
          pushToast(err instanceof Error ? err.message : "Failed to load rules");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, pushToast]);

  const currentConditions = useMemo<RuleConditions>(() => {
    const cond: RuleConditions = {};
    if (merchantContains.trim()) cond.merchant_contains = merchantContains.trim();
    if (rawNameContains.trim()) cond.raw_name_contains = rawNameContains.trim();
    const minC = parseOptionalDollarsToCents(amountMinStr);
    const maxC = parseOptionalDollarsToCents(amountMaxStr);
    if (minC != null) cond.amount_min_cents = minC;
    if (maxC != null) cond.amount_max_cents = maxC;
    if (direction !== "any") cond.direction = direction;
    return cond;
  }, [merchantContains, rawNameContains, amountMinStr, amountMaxStr, direction]);

  const hasMatchCriteria = Boolean(
    currentConditions.merchant_contains ||
      currentConditions.raw_name_contains ||
      currentConditions.amount_min_cents != null ||
      currentConditions.amount_max_cents != null,
  );

  // Debounced live dry-run preview whenever builder fields change
  useEffect(() => {
    let cancelled = false;
    if (!hasMatchCriteria) {
      setDryRun({ matched_count: 0, previews: [] });
      return;
    }
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await api.dryRunRule({
            conditions: currentConditions,
            actions: {
              set_category_id: categoryId || null,
              rename_merchant: renameMerchant.trim() || null,
              mark_reviewed: markReviewed,
            },
          });
          if (!cancelled) setDryRun(res);
        } catch {
          if (!cancelled) setDryRun(null);
        }
      })();
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hasMatchCriteria, currentConditions, categoryId, renameMerchant, markReviewed, refreshTick]);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const applyExampleChip = (merchant: string) => {
    setMerchantContains(merchant);
    const catName = catById.get(categoryId)?.name ?? "Category";
    setRuleName(`${merchant} -> ${catName}`);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasMatchCriteria) {
      pushToast("Enter at least one match condition (merchant, raw statement, or amount range)");
      return;
    }
    const finalName =
      ruleName.trim() ||
      `${merchantContains.trim() || rawNameContains.trim() || "Rule"} -> ${catById.get(categoryId)?.name ?? "Action"}`;
    try {
      await api.createRule({
        name: finalName,
        priority: (rules.length + 1) * 10,
        is_enabled: true,
        conditions: currentConditions,
        actions: {
          set_category_id: categoryId || null,
          rename_merchant: renameMerchant.trim() || null,
          mark_reviewed: markReviewed,
        },
        stop_processing: true,
      });
      setRuleName("");
      setMerchantContains("");
      setRawNameContains("");
      setAmountMinStr("");
      setAmountMaxStr("");
      setRenameMerchant("");
      triggerRefresh();
      pushToast(`Saved deterministic rule "${finalName}"`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to save rule");
    }
  };

  const handleDraftRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiPrompt.trim()) return;
    setDrafting(true);
    try {
      const res = await api.draftRule(aiPrompt.trim());
      setDraftResult(res);
      setRuleName(res.rule.name);
      setMerchantContains(res.rule.conditions.merchant_contains ?? "");
      setRawNameContains(res.rule.conditions.raw_name_contains ?? "");
      setDirection(res.rule.conditions.direction ?? "outflow");
      setRenameMerchant(res.rule.actions.rename_merchant ?? "");
      if (res.rule.actions.set_category_id) setCategoryId(res.rule.actions.set_category_id);
      setMarkReviewed(Boolean(res.rule.actions.mark_reviewed));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to draft rule");
    } finally {
      setDrafting(false);
    }
  };

  const toggleRule = async (rule: Rule) => {
    const prevEnabled = rule.is_enabled;
    const nextEnabled = !prevEnabled;
    bumpDomainEpoch("rules");
    setRules((cur) => {
      const updated = cur.map((r) => (r.id === rule.id ? { ...r, is_enabled: nextEnabled } : r));
      setCached(CACHE_KEYS.rules, updated);
      return updated;
    });
    try {
      await api.updateRule(rule.id, { is_enabled: nextEnabled });
    } catch (err) {
      bumpDomainEpoch("rules");
      setRules((cur) => {
        const reverted = cur.map((r) => (r.id === rule.id ? { ...r, is_enabled: prevEnabled } : r));
        setCached(CACHE_KEYS.rules, reverted);
        return reverted;
      });
      pushToast(err instanceof Error ? err.message : "Failed to update rule");
    }
  };

  const moveRule = async (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= rules.length) return;
    const next = [...rules];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    setReordering(true);
    try {
      const updated = await api.reorderRules(next.map((r) => r.id));
      setRules(updated);
      triggerRefresh();
      pushToast(`Updated rule priority for "${moved.name}"`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to reorder rules");
    } finally {
      setReordering(false);
    }
  };

  const handleApplyRetroactively = async () => {
    setApplyingAll(true);
    try {
      const res = await api.applyRules();
      triggerRefresh();
      pushToast(
        res.updated_count > 0
          ? `Applied rules retroactively to ${res.updated_count} transactions`
          : "All transactions already match active rules (0 updated)",
        res.updated_count > 0,
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to apply rules");
    } finally {
      setApplyingAll(false);
    }
  };

  const deleteRule = async (id: string) => {
    try {
      await api.deleteRule(id);
      triggerRefresh();
      pushToast("Deleted rule");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to delete rule");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Plain-English AI Rule Drafter */}
      <div className="card card-compact">
        <form onSubmit={handleDraftRule} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Icon name="sparkles" size={15} />
          <input
            type="text"
            className="input"
            style={{ flex: 1, minWidth: 240 }}
            placeholder='Draft a rule in plain English: "Categorize Stumptown Coffee charges as Coffee & Cafes and auto-review"'
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
          />
          <PrivacyBadge
            scope={draftResult?.privacy_scope ?? aiStatus?.insights_profile.privacy_scope ?? "on_this_host"}
            host={draftResult?.host ?? aiStatus?.insights_profile.host}
          />
          <button type="submit" className="btn btn-primary" disabled={drafting}>
            {drafting ? "Drafting..." : "Draft Rule"}
          </button>
        </form>
        {draftResult && (
          <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-secondary)" }}>
            Draft loaded into the Rule Builder below — matched{" "}
            <strong className="tabular-nums">{draftResult.dry_run.matched_count}</strong> transactions. AI never saves
            rules without your explicit confirmation.
          </div>
        )}
      </div>

      {/* Rule Builder + Live Dry-Run Preview */}
      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">Deterministic Rule Builder</h2>
            <span className="badge badge-local">Runs before AI</span>
          </div>

          {exampleMerchants.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Quick examples:</span>
              {exampleMerchants.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="filter-chip"
                  style={{ fontFamily: "var(--font-sans)", fontSize: 11 }}
                  onClick={() => applyExampleChip(m)}
                >
                  {m}
                </button>
              ))}
            </div>
          )}

          <form onSubmit={handleSaveRule} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span className="section-label">Rule Name</span>
              <input
                type="text"
                className="input"
                placeholder="e.g., Coffee Roasters -> Coffee & Cafes"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
              />
            </label>

            <div className="grid-2" style={{ gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">If Merchant Contains</span>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g., Blue Bottle"
                  value={merchantContains}
                  onChange={(e) => setMerchantContains(e.target.value)}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">If Raw Statement Contains</span>
                <input
                  type="text"
                  className="input mono"
                  placeholder="e.g., SQ *BLUE BOTTLE"
                  value={rawNameContains}
                  onChange={(e) => setRawNameContains(e.target.value)}
                />
              </label>
            </div>

            <div className="grid-3" style={{ gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Min Amount ($)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input tabular-nums"
                  placeholder="0.00"
                  value={amountMinStr}
                  onChange={(e) => setAmountMinStr(e.target.value)}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Max Amount ($)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input tabular-nums"
                  placeholder="Any"
                  value={amountMaxStr}
                  onChange={(e) => setAmountMaxStr(e.target.value)}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Direction</span>
                <select
                  className="select"
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as RuleDirection)}
                >
                  <option value="outflow">Outflow (−)</option>
                  <option value="inflow">Inflow (+)</option>
                  <option value="any">Any</option>
                </select>
              </label>
            </div>

            <div className="grid-2" style={{ gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Then Set Category</span>
                <select className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Keep existing category</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.group_name})
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span className="section-label">Rename Merchant (Optional)</span>
                <input
                  type="text"
                  className="input"
                  placeholder="Clean display name..."
                  value={renameMerchant}
                  onChange={(e) => setRenameMerchant(e.target.value)}
                />
              </label>
            </div>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={markReviewed}
                onChange={(e) => setMarkReviewed(e.target.checked)}
              />
              <span>Auto-mark matched transactions as reviewed</span>
            </label>

            <div style={{ marginTop: 4 }}>
              <button type="submit" className="btn btn-primary" disabled={!hasMatchCriteria}>
                Save Rule
              </button>
            </div>
          </form>
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">Live Dry-Run Preview</h2>
            <span className="badge chip-shared tabular-nums">
              {dryRun?.matched_count ?? 0} matches
            </span>
          </div>
          {!hasMatchCriteria ? (
            <div className="empty-state" style={{ padding: "24px 14px" }}>
              <div className="empty-state-icon">
                <Icon name="rules" size={16} />
              </div>
              <div className="empty-state-title">Enter a match condition to preview</div>
              <div className="empty-state-desc">
                Pick a quick example chip or type a merchant, raw statement text, or amount range to see matching transactions live.
              </div>
            </div>
          ) : (
            <div style={{ maxHeight: 280, overflowY: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Merchant</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(dryRun?.previews ?? []).map((p) => (
                    <tr key={p.transaction_id}>
                      <td className="tabular-nums" style={{ color: "var(--text-muted)", fontSize: 12 }}>
                        {p.posted_date}
                      </td>
                      <td>
                        {p.after_merchant}
                        {p.after_merchant !== p.before_merchant && (
                          <span style={{ fontSize: 10, color: "var(--text-muted)", marginLeft: 5 }}>
                            (was {p.before_merchant})
                          </span>
                        )}
                      </td>
                      <td className="num">
                        <MoneyCell cents={p.amount_cents} />
                      </td>
                    </tr>
                  ))}
                  {(dryRun?.previews.length ?? 0) === 0 && (
                    <tr>
                      <td colSpan={3} style={{ color: "var(--text-muted)", fontSize: 12 }}>
                        No transactions match this condition yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Ordered Rules Table */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 10px", marginBottom: 0 }}>
          <div>
            <h2 className="card-title">Ordered Rules ({rules.length})</h2>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Evaluated top-to-bottom before AI categorization
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void handleApplyRetroactively()}
            disabled={applyingAll || rules.length === 0}
          >
            <Icon name="check" size={12} />
            {applyingAll ? "Applying..." : "Apply Rules Retroactively"}
          </button>
        </div>

        {rules.length === 0 ? (
          <div style={{ padding: 16 }}>
            <div className="empty-state">
              <div className="empty-state-title">No deterministic rules yet</div>
              <div className="empty-state-desc">
                Create a rule above or draft one in plain English to categorize recurring merchants automatically.
              </div>
            </div>
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Priority</th>
                  <th>Rule</th>
                  <th>Conditions</th>
                  <th>Action</th>
                  <th>Status</th>
                  <th className="num">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r, idx) => (
                  <tr key={r.id}>
                    <td className="mono tabular-nums" style={{ color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <span>#{r.priority}</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ padding: "1px 5px" }}
                          disabled={idx === 0 || reordering}
                          onClick={() => void moveRule(idx, -1)}
                          aria-label={`Move ${r.name} up`}
                          title="Increase priority"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ padding: "1px 5px" }}
                          disabled={idx === rules.length - 1 || reordering}
                          onClick={() => void moveRule(idx, 1)}
                          aria-label={`Move ${r.name} down`}
                          title="Decrease priority"
                        >
                          ↓
                        </button>
                      </div>
                    </td>
                    <td style={{ fontWeight: 500 }}>{r.name}</td>
                    <td className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                      {formatRuleConditions(r.conditions)}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {r.actions.set_category_id && (
                          <span className="badge chip-shared">
                            {catById.get(r.actions.set_category_id)?.name ?? r.actions.set_category_id}
                          </span>
                        )}
                        {r.actions.rename_merchant && (
                          <span className="badge chip-private">→ {r.actions.rename_merchant}</span>
                        )}
                        {r.actions.mark_reviewed && (
                          <span className="badge badge-local">Auto-review</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`badge ${r.is_enabled ? "badge-local" : "chip-shared"}`}
                        style={{ border: "none", cursor: "pointer" }}
                        onClick={() => void toggleRule(r)}
                      >
                        {r.is_enabled ? "Enabled" : "Paused"}
                      </button>
                    </td>
                    <td className="num">
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => void deleteRule(r.id)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
