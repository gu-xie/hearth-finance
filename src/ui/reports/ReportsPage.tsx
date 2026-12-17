import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../contracts/api";
import type { CashFlowReport, NetWorthPoint, SavedReport, Transaction } from "../../contracts/types";
import { useApp, usePrivacyBlurOptional } from "../../state/AppContext";
import { formatYearMonth, getCurrentYearMonth, shiftYearMonth } from "../../utils/date";
import { Icon } from "../shared/Icon";
import { formatCents, MoneyCell } from "../shared/MoneyCell";
import { SankeyChart } from "../shared/SankeyChart";

interface MonthlyIncomeExpense {
  month: string;
  income_cents: number;
  expense_cents: number;
  net_savings_cents: number;
  savings_rate_pct: number;
}

export const ReportsPage: React.FC = () => {
  const { refreshTick, triggerRefresh, pushToast, navigateToTransactions } = useApp();
  const blurred = usePrivacyBlurOptional();

  const [selectedMonth, setSelectedMonth] = useState<string>(() => getCurrentYearMonth());
  const [cashFlow, setCashFlow] = useState<CashFlowReport | null>(null);
  const [netWorth, setNetWorth] = useState<NetWorthPoint[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [savedReports, setSavedReports] = useState<SavedReport[]>([]);
  const [newReportName, setNewReportName] = useState("");
  const [hoveredNwIdx, setHoveredNwIdx] = useState<number | null>(null);
  const [hoveredIeIdx, setHoveredIeIdx] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [cf, nw, txs, reps] = await Promise.all([
          api.getCashFlow(selectedMonth),
          api.getNetWorth(12),
          api.getTransactions(),
          api.getSavedReports(),
        ]);
        if (!cancelled) {
          setCashFlow(cf);
          setNetWorth(nw);
          setTransactions(txs);
          setSavedReports(reps);
        }
      } catch (err) {
        if (!cancelled) {
          pushToast(err instanceof Error ? err.message : "Failed to load reports");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, selectedMonth, pushToast]);

  const topMerchants = useMemo(() => {
    const totals = new Map<string, { cents: number; count: number }>();
    for (const tx of transactions) {
      if (tx.is_transfer || tx.is_hidden || tx.amount_cents >= 0) continue;
      const cur = totals.get(tx.merchant_name) ?? { cents: 0, count: 0 };
      cur.cents += Math.abs(tx.amount_cents);
      cur.count += 1;
      totals.set(tx.merchant_name, cur);
    }
    return Array.from(totals.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.cents - a.cents)
      .slice(0, 8);
  }, [transactions]);

  const maxMerchant = Math.max(...topMerchants.map((m) => m.cents), 1);

  // 12-Month Income vs Expense paired chart dataset
  const monthlyIncomeExpense = useMemo<MonthlyIncomeExpense[]>(() => {
    const map = new Map<string, { income: number; expense: number }>();
    for (const tx of transactions) {
      if (tx.is_transfer || tx.is_hidden) continue;
      const ym = tx.posted_date.slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(ym)) continue;
      const cur = map.get(ym) ?? { income: 0, expense: 0 };
      if (tx.amount_cents > 0) cur.income += tx.amount_cents;
      else if (tx.amount_cents < 0) cur.expense += Math.abs(tx.amount_cents);
      map.set(ym, cur);
    }
    const sortedMonths = Array.from(map.keys()).sort().slice(-12);
    return sortedMonths.map((month) => {
      const { income, expense } = map.get(month)!;
      const net = income - expense;
      const rate = income > 0 ? Number(((net / income) * 100).toFixed(1)) : 0;
      return {
        month,
        income_cents: income,
        expense_cents: expense,
        net_savings_cents: net,
        savings_rate_pct: rate,
      };
    });
  }, [transactions]);

  const handleSaveReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newReportName.trim()) return;
    try {
      await api.createSavedReport({
        name: newReportName.trim(),
        report_type: "custom_cash_flow",
        query_json: JSON.stringify({ month: cashFlow?.month ?? selectedMonth, include_transfers: false }),
      });
      setNewReportName("");
      triggerRefresh();
      pushToast("Saved custom report");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to save report");
    }
  };

  const handleLoadSavedReport = (rep: SavedReport) => {
    try {
      const parsed = JSON.parse(rep.query_json) as { month?: string };
      if (parsed.month && /^\d{4}-\d{2}$/.test(parsed.month)) {
        setSelectedMonth(parsed.month);
      }
      pushToast(`Loaded saved view: ${rep.name}`);
    } catch {
      pushToast(`Opened report: ${rep.name}`);
    }
  };

  const handleDeleteSavedReport = async (rep: SavedReport) => {
    try {
      await api.deleteSavedReport(rep.id);
      triggerRefresh();
      pushToast(`Deleted saved report "${rep.name}"`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to delete report");
    }
  };

  const handleSankeySelect = (label: string, kind: "income" | "expense" | "savings") => {
    if (kind === "savings") return;
    const q = label.includes(" ") ? `category:"${label}"` : `category:${label}`;
    navigateToTransactions(q, "all");
  };

  // Render P1-1 scaled 12-Month Net Worth bar chart ([min - pad, max + pad])
  const renderNetWorthBars = () => {
    if (netWorth.length === 0) {
      return (
        <div className="empty-state" style={{ padding: "24px 14px" }}>
          <div className="empty-state-icon">
            <Icon name="reports" size={16} />
          </div>
          <div className="empty-state-title">No net worth history yet</div>
          <div className="empty-state-desc">
            Add accounts or load 12-month sample data to track monthly net worth progression.
          </div>
        </div>
      );
    }

    const width = 460;
    const height = 210;
    const padLeft = 58;
    const padRight = 12;
    const padTop = 14;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const plotBottom = padTop + plotH;

    const vals = netWorth.map((p) => p.net_worth_cents);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const pad = Math.max((rawMax - rawMin) * 0.16, 10000);
    const minVal = rawMin - pad;
    const maxVal = rawMax + pad;
    const range = Math.max(maxVal - minVal, 1);

    const slotW = plotW / Math.max(netWorth.length, 1);
    const barW = Math.min(26, Math.max(10, slotW * 0.64));

    const yTicks = [0, 0.5, 1].map((r) => ({
      y: padTop + r * plotH,
      label: formatCents(Math.round(minVal + (1 - r) * range), { compact: true }),
    }));

    const hovered = hoveredNwIdx !== null ? netWorth[hoveredNwIdx] : null;
    const leftPct =
      hoveredNwIdx !== null
        ? ((padLeft + (hoveredNwIdx + 0.5) * slotW) / width) * 100
        : 0;
    const tipOnLeft = hoveredNwIdx !== null && hoveredNwIdx > netWorth.length / 2;

    return (
      <div className="chart-wrap" onMouseLeave={() => setHoveredNwIdx(null)} data-testid="reports-networth-chart">
        <svg viewBox={`0 0 ${width} ${height}`} style={{ width: "100%", height: "auto", display: "block" }}>
          {yTicks.map((t, i) => (
            <g key={i}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={t.y}
                y2={t.y}
                stroke="var(--chart-grid)"
                strokeDasharray="3 4"
              />
              <text
                x={padLeft - 8}
                y={t.y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill="var(--text-faint)"
                className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
              >
                {t.label}
              </text>
            </g>
          ))}

          {netWorth.map((pt, i) => {
            const ratio = Math.max(0.08, (pt.net_worth_cents - minVal) / range);
            const barH = Math.max(10, ratio * plotH);
            const x = padLeft + i * slotW + (slotW - barW) / 2;
            const y = plotBottom - barH;
            const isLast = i === netWorth.length - 1;
            const isHovered = hoveredNwIdx === i;
            const monthShort = formatYearMonth(pt.date.slice(0, 7), "short").split(" ")[0] ?? pt.date.slice(5, 7);
            return (
              <g
                key={pt.date}
                style={{ cursor: "pointer" }}
                onMouseEnter={() => setHoveredNwIdx(i)}
              >
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx="3"
                  fill={isLast || isHovered ? "var(--chart-income)" : "var(--chart-expense-1)"}
                  fillOpacity={isHovered ? 1 : isLast ? 0.88 : 0.48}
                  style={{ transition: "fill-opacity 110ms ease" }}
                />
                <text
                  x={x + barW / 2}
                  y={height - 6}
                  textAnchor="middle"
                  fontSize="9.5"
                  fill={isHovered ? "var(--text-primary)" : "var(--text-muted)"}
                  className="tabular-nums"
                >
                  {monthShort}
                </text>
              </g>
            );
          })}
        </svg>

        {hovered && (
          <div
            className="chart-tooltip"
            style={{
              top: 6,
              left: tipOnLeft ? undefined : `min(calc(${leftPct.toFixed(1)}% + 8px), calc(100% - 180px))`,
              right: tipOnLeft ? `min(calc(${(100 - leftPct).toFixed(1)}% + 8px), calc(100% - 180px))` : undefined,
            }}
          >
            <div className="chart-tooltip-title">
              {formatYearMonth(hovered.date.slice(0, 7), "long")}
            </div>
            <div className="chart-tooltip-row">
              <span>Net Worth</span>
              <strong className={`tabular-nums ${blurred ? "privacy-blur" : ""}`} style={{ color: "var(--green)" }}>
                {formatCents(hovered.net_worth_cents)}
              </strong>
            </div>
            <div className="chart-tooltip-row">
              <span>Assets</span>
              <span className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}>
                {formatCents(hovered.assets_cents)}
              </span>
            </div>
            <div className="chart-tooltip-row">
              <span>Liabilities</span>
              <span className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}>
                {formatCents(-hovered.liabilities_cents)}
              </span>
            </div>
          </div>
        )}
      </div>
    );
  };

  // Render 12-Month Income vs Expense grouped SVG bar chart (P1-1)
  const renderIncomeVsExpenseChart = () => {
    if (monthlyIncomeExpense.length === 0) {
      return (
        <div className="empty-state" style={{ padding: "24px 14px" }}>
          <div className="empty-state-icon">
            <Icon name="reports" size={16} />
          </div>
          <div className="empty-state-title">No income or expense history yet</div>
          <div className="empty-state-desc">
            Import transactions or load sample data to compare monthly income, spending, and savings rate.
          </div>
        </div>
      );
    }

    const width = 760;
    const height = 215;
    const padLeft = 60;
    const padRight = 16;
    const padTop = 14;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const plotBottom = padTop + plotH;

    const maxVal = Math.max(
      ...monthlyIncomeExpense.flatMap((m) => [m.income_cents, m.expense_cents]),
      10000,
    );
    const yMax = Math.ceil((maxVal * 1.12) / 10000) * 10000;

    const slotW = plotW / Math.max(monthlyIncomeExpense.length, 1);
    const pairGap = 3;
    const barW = Math.min(20, Math.max(6, (slotW * 0.7 - pairGap) / 2));

    const yTicks = [0, 0.33, 0.66, 1].map((r) => ({
      y: padTop + r * plotH,
      label: formatCents(Math.round((1 - r) * yMax), { compact: true }),
    }));

    const hovered = hoveredIeIdx !== null ? monthlyIncomeExpense[hoveredIeIdx] : null;
    const leftPct =
      hoveredIeIdx !== null
        ? ((padLeft + (hoveredIeIdx + 0.5) * slotW) / width) * 100
        : 0;
    const tipOnLeft = hoveredIeIdx !== null && hoveredIeIdx > monthlyIncomeExpense.length / 2;

    return (
      <div className="chart-wrap" onMouseLeave={() => setHoveredIeIdx(null)} data-testid="income-expense-chart">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          style={{ width: "100%", height: "auto", display: "block" }}
          role="img"
          aria-label="12-Month Income vs Expense bar chart"
        >
          {yTicks.map((t, i) => (
            <g key={i}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={t.y}
                y2={t.y}
                stroke="var(--chart-grid)"
                strokeDasharray="3 4"
              />
              <text
                x={padLeft - 8}
                y={t.y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill="var(--text-faint)"
                className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}
              >
                {t.label}
              </text>
            </g>
          ))}

          {monthlyIncomeExpense.map((m, i) => {
            const centerX = padLeft + (i + 0.5) * slotW;
            const incH = Math.max(2, (m.income_cents / yMax) * plotH);
            const expH = Math.max(2, (m.expense_cents / yMax) * plotH);
            const incX = centerX - barW - pairGap / 2;
            const expX = centerX + pairGap / 2;
            const isHovered = hoveredIeIdx === i;
            const monthShort = formatYearMonth(m.month, "short").split(" ")[0] ?? m.month;

            return (
              <g
                key={m.month}
                style={{ cursor: "pointer" }}
                onMouseEnter={() => setHoveredIeIdx(i)}
                onClick={() => setSelectedMonth(m.month)}
              >
                {isHovered && (
                  <rect
                    x={padLeft + i * slotW + 2}
                    y={padTop}
                    width={Math.max(slotW - 4, 8)}
                    height={plotH}
                    rx="4"
                    fill="var(--accent-soft)"
                  />
                )}
                <rect
                  x={incX}
                  y={plotBottom - incH}
                  width={barW}
                  height={incH}
                  rx="2"
                  fill="var(--chart-income)"
                  fillOpacity={isHovered ? 1 : 0.85}
                />
                <rect
                  x={expX}
                  y={plotBottom - expH}
                  width={barW}
                  height={expH}
                  rx="2"
                  fill="var(--chart-expense-1)"
                  fillOpacity={isHovered ? 0.95 : 0.6}
                />
                <text
                  x={centerX}
                  y={height - 6}
                  textAnchor="middle"
                  fontSize="10"
                  fill={isHovered ? "var(--text-primary)" : "var(--text-muted)"}
                  fontWeight={isHovered ? "600" : "400"}
                  className="tabular-nums"
                >
                  {monthShort}
                </text>
              </g>
            );
          })}
        </svg>

        {hovered && (
          <div
            className="chart-tooltip"
            style={{
              top: 6,
              left: tipOnLeft ? undefined : `min(calc(${leftPct.toFixed(1)}% + 10px), calc(100% - 195px))`,
              right: tipOnLeft ? `min(calc(${(100 - leftPct).toFixed(1)}% + 10px), calc(100% - 195px))` : undefined,
            }}
          >
            <div className="chart-tooltip-title">{formatYearMonth(hovered.month, "long")}</div>
            <div className="chart-tooltip-row">
              <span>Income</span>
              <strong className={`tabular-nums ${blurred ? "privacy-blur" : ""}`} style={{ color: "var(--green)" }}>
                {formatCents(hovered.income_cents)}
              </strong>
            </div>
            <div className="chart-tooltip-row">
              <span>Expense</span>
              <span className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}>
                {formatCents(hovered.expense_cents)}
              </span>
            </div>
            <div className="chart-tooltip-row">
              <span>Net Savings</span>
              <strong className={`tabular-nums ${blurred ? "privacy-blur" : ""}`}>
                {formatCents(hovered.net_savings_cents, { showSign: true })}
              </strong>
            </div>
            <div className="chart-tooltip-row">
              <span>Savings Rate</span>
              <span className="tabular-nums">{hovered.savings_rate_pct}%</span>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Saved Reports Bar */}
      <div className="card card-compact">
        <div className="card-header" style={{ marginBottom: 8 }}>
          <h2 className="card-title">Saved Custom Reports</h2>
          <form onSubmit={handleSaveReport} style={{ display: "flex", gap: 8 }}>
            <input
              type="text"
              className="input"
              placeholder="New report name..."
              value={newReportName}
              onChange={(e) => setNewReportName(e.target.value)}
            />
            <button type="submit" className="btn btn-primary btn-sm">
              Save View
            </button>
          </form>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {savedReports.map((r) => (
            <span
              key={r.id}
              className="badge chip-shared"
              style={{ padding: "3px 6px 3px 10px", gap: 6 }}
            >
              <button
                type="button"
                style={{
                  border: "none",
                  background: "transparent",
                  padding: 0,
                  cursor: "pointer",
                  fontWeight: 500,
                  color: "inherit",
                }}
                onClick={() => handleLoadSavedReport(r)}
              >
                {r.name}
              </button>
              <button
                type="button"
                style={{
                  border: "none",
                  background: "transparent",
                  padding: "0 2px",
                  cursor: "pointer",
                  color: "var(--text-muted)",
                  display: "inline-flex",
                  alignItems: "center",
                }}
                onClick={() => void handleDeleteSavedReport(r)}
                aria-label={`Delete saved report ${r.name}`}
                title="Delete saved report"
              >
                <Icon name="x" size={11} />
              </button>
            </span>
          ))}
          {savedReports.length === 0 && (
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              No saved reports yet — enter a name and click Save View to bookmark this month.
            </span>
          )}
        </div>
      </div>

      {/* 12-Month Income vs Expense Paired Bar Chart (P1-1) */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">12-Month Income vs Expense</h2>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Click any month to inspect its Cash Flow Sankey below · Transfers excluded
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 11, color: "var(--text-secondary)" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span className="status-dot" style={{ background: "var(--chart-income)" }} /> Income
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span className="status-dot" style={{ background: "var(--chart-expense-1)" }} /> Expense
            </span>
          </div>
        </div>
        {renderIncomeVsExpenseChart()}
      </div>

      {/* Cash Flow Sankey + Scaled 12-Month Net Worth SVG Bars */}
      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                Cash Flow — {formatYearMonth(cashFlow?.month ?? selectedMonth, "short")}
              </h2>
              <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                Savings rate{" "}
                <strong className="tabular-nums" style={{ color: "var(--green)" }}>
                  {cashFlow?.savings_rate_pct ?? 0}%
                </strong>
              </div>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }} role="group" aria-label="Cash flow month">
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => setSelectedMonth((m) => shiftYearMonth(m, -1))}
                aria-label="Previous report month"
              >
                ‹
              </button>
              <span className="tabular-nums" style={{ minWidth: 74, textAlign: "center", fontSize: 12, fontWeight: 600 }}>
                {formatYearMonth(cashFlow?.month ?? selectedMonth, "short")}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => setSelectedMonth((m) => shiftYearMonth(m, 1))}
                aria-label="Next report month"
              >
                ›
              </button>
            </div>
          </div>
          {cashFlow && <SankeyChart report={cashFlow} onSelectGroup={handleSankeySelect} />}
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">12-Month Net Worth History</h2>
            <span className="section-label">Assets − Liabilities</span>
          </div>
          {renderNetWorthBars()}
        </div>
      </div>

      {/* Top Merchants Breakdown (Clickable Drilldown) */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
          <div>
            <h2 className="card-title">Top Merchants (12 Months)</h2>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Excluding internal transfers · Click any merchant to filter ledger
            </div>
          </div>
        </div>
        {topMerchants.length === 0 ? (
          <div style={{ padding: 16 }}>
            <div className="empty-state" style={{ padding: "20px 14px" }}>
              <div className="empty-state-title">No merchant spend recorded yet</div>
              <div className="empty-state-desc">
                Add or import transactions to rank your highest-spend household merchants.
              </div>
            </div>
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Merchant</th>
                  <th style={{ width: "40%" }}>Share</th>
                  <th className="num">Transactions</th>
                  <th className="num">Total Spend</th>
                </tr>
              </thead>
              <tbody>
                {topMerchants.map((m) => (
                  <tr
                    key={m.name}
                    style={{ cursor: "pointer" }}
                    onClick={() => navigateToTransactions(m.name, "all")}
                    title={`Inspect ${m.name} transactions`}
                  >
                    <td style={{ fontWeight: 500 }}>{m.name}</td>
                    <td>
                      <div className="prob-bar-track">
                        <div
                          className="prob-bar-fill"
                          style={{
                            width: `${Math.round((m.cents / maxMerchant) * 100)}%`,
                            background: "var(--chart-expense-2)",
                          }}
                        />
                      </div>
                    </td>
                    <td className="num" style={{ color: "var(--text-muted)" }}>
                      {m.count}
                    </td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      <MoneyCell cents={-m.cents} />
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
