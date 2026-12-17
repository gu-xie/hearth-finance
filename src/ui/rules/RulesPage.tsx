import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../contracts/api";
import type { AiStatus, Category, DraftRuleResponse, Rule, RuleDryRunResult } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";
import { MoneyCell } from "../shared/MoneyCell";
import { PrivacyBadge } from "../shared/PrivacyBadge";

export const RulesPage: React.FC = () => {
  const { refreshTick, triggerRefresh, pushToast } = useApp();
  const [rules, setRules] = useState<Rule[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);

  // Rule builder state
  const [ruleName, setRuleName] = useState("DoorDash -> Dining");
  const [merchantContains, setMerchantContains] = useState("DoorDash");
  const [categoryId, setCategoryId] = useState("cat-dining");
  const [markReviewed, setMarkReviewed] = useState(true);
  const [dryRun, setDryRun] = useState<RuleDryRunResult | null>(null);

  // Plain-English AI Rule Drafter
  const [aiPrompt, setAiPrompt] = useState("");
  const [draftResult, setDraftResult] = useState<DraftRuleResponse | null>(null);
  const [drafting, setDrafting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [rs, cats, ai] = await Promise.all([
          api.getRules(),
          api.getCategories(),
          api.getAiStatus(),
        ]);
        if (!cancelled) {
          setRules(rs);
          setCategories(cats);
          setAiStatus(ai);
          if (cats.length > 0 && !cats.some((c) => c.id === categoryId)) {
            setCategoryId(cats[0].id);
          }
        }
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

  // Live dry-run preview whenever builder fields change
  useEffect(() => {
    let cancelled = false;
    if (!merchantContains.trim()) {
      setDryRun({ matched_count: 0, previews: [] });
      return;
    }
    (async () => {
      try {
        const res = await api.dryRunRule({
          conditions: { merchant_contains: merchantContains.trim(), direction: "outflow" },
          actions: { set_category_id: categoryId, mark_reviewed: markReviewed },
        });
        if (!cancelled) setDryRun(res);
      } catch {
        if (!cancelled) setDryRun(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [merchantContains, categoryId, markReviewed, refreshTick]);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim() || !merchantContains.trim()) return;
    try {
      await api.createRule({
        name: ruleName.trim(),
        priority: (rules.length + 1) * 10,
        is_enabled: true,
        conditions: { merchant_contains: merchantContains.trim(), direction: "outflow" },
        actions: { set_category_id: categoryId, mark_reviewed: markReviewed },
        stop_processing: true,
      });
      triggerRefresh();
      pushToast(`Saved deterministic rule "${ruleName.trim()}"`);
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
      if (res.rule.actions.set_category_id) setCategoryId(res.rule.actions.set_category_id);
      setMarkReviewed(Boolean(res.rule.actions.mark_reviewed));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to draft rule");
    } finally {
      setDrafting(false);
    }
  };

  const toggleRule = async (rule: Rule) => {
    try {
      await api.updateRule(rule.id, { is_enabled: !rule.is_enabled });
      triggerRefresh();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update rule");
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
          <form onSubmit={handleSaveRule} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span className="section-label">Rule Name</span>
              <input
                type="text"
                className="input"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                required
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span className="section-label">If Merchant Contains</span>
              <input
                type="text"
                className="input"
                value={merchantContains}
                onChange={(e) => setMerchantContains(e.target.value)}
                required
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span className="section-label">Then Set Category</span>
              <select className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.group_name})
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={markReviewed}
                onChange={(e) => setMarkReviewed(e.target.checked)}
              />
              <span>Auto-mark matched transactions as reviewed</span>
            </label>

            <div style={{ marginTop: 4 }}>
              <button type="submit" className="btn btn-primary">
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
          <div style={{ maxHeight: 240, overflowY: "auto" }}>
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
                    <td>{p.after_merchant}</td>
                    <td className="num">
                      <MoneyCell cents={p.amount_cents} />
                    </td>
                  </tr>
                ))}
                {(dryRun?.previews.length ?? 0) === 0 && (
                  <tr>
                    <td colSpan={3} style={{ color: "var(--text-muted)", fontSize: 12 }}>
                      No transactions match this condition.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Ordered Rules Table */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
          <h2 className="card-title">Ordered Rules ({rules.length})</h2>
        </div>
        <table className="data-table">
          <thead>
            <tr>
              <th>Priority</th>
              <th>Rule</th>
              <th>Condition</th>
              <th>Action</th>
              <th>Status</th>
              <th className="num">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id}>
                <td className="mono tabular-nums" style={{ color: "var(--text-muted)" }}>
                  #{r.priority}
                </td>
                <td style={{ fontWeight: 500 }}>{r.name}</td>
                <td className="mono" style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                  merchant ~ &quot;{r.conditions.merchant_contains ?? "*"}&quot;
                </td>
                <td>
                  <span className="badge chip-shared">
                    {catById.get(r.actions.set_category_id ?? "")?.name ?? "None"}
                  </span>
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
    </div>
  );
};
