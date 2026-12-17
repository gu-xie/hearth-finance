import React, { useEffect, useMemo, useState } from "react";
import { api } from "../../contracts/api";
import type { CashFlowReport, NetWorthPoint, SavedReport, Transaction } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { getCurrentYearMonth } from "../../utils/date";
import { MoneyCell } from "../shared/MoneyCell";
import { SankeyChart } from "../shared/SankeyChart";

export const ReportsPage: React.FC = () => {
  const { refreshTick, triggerRefresh, pushToast } = useApp();
  const [cashFlow, setCashFlow] = useState<CashFlowReport | null>(null);
  const [netWorth, setNetWorth] = useState<NetWorthPoint[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [savedReports, setSavedReports] = useState<SavedReport[]>([]);
  const [newReportName, setNewReportName] = useState("");
  const currentMonth = getCurrentYearMonth();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [cf, nw, txs, reps] = await Promise.all([
          api.getCashFlow(currentMonth),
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
  }, [refreshTick, currentMonth, pushToast]);

  const topMerchants = useMemo(() => {
    const totals = new Map<string, { cents: number; count: number }>();
    for (const tx of transactions) {
      if (tx.is_transfer || tx.amount_cents >= 0) continue;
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

  const handleSaveReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newReportName.trim()) return;
    await api.createSavedReport({
      name: newReportName.trim(),
      report_type: "custom_cash_flow",
      query_json: JSON.stringify({ month: cashFlow?.month ?? currentMonth, include_transfers: false }),
    });
    setNewReportName("");
    triggerRefresh();
    pushToast("Saved custom report");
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
            <span key={r.id} className="badge chip-shared" style={{ padding: "4px 10px" }}>
              {r.name}
            </span>
          ))}
        </div>
      </div>

      {/* Cash Flow Sankey + 12-Month Net Worth SVG Bars */}
      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">Monthly Cash Flow Sankey</h2>
            <span className="badge badge-local tabular-nums">
              {cashFlow?.savings_rate_pct ?? 0}% saved
            </span>
          </div>
          {cashFlow && <SankeyChart report={cashFlow} />}
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="card-title">12-Month Net Worth History</h2>
            <span className="section-label">Assets − Liabilities</span>
          </div>
          <svg viewBox="0 0 420 200" style={{ width: "100%", height: "auto", display: "block" }}>
            {netWorth.map((pt, i) => {
              const vals = netWorth.map((p) => p.net_worth_cents);
              const max = Math.max(...vals, 1);
              const min = Math.min(...vals, 0);
              const range = Math.max(max - min, 1);
              const barH = Math.max(18, ((pt.net_worth_cents - min) / range) * 145 + 20);
              const barW = 24;
              const x = 14 + i * 33;
              const y = 178 - barH;
              return (
                <g key={pt.date}>
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx="3"
                    fill={i === netWorth.length - 1 ? "var(--chart-income)" : "var(--chart-expense-1)"}
                    fillOpacity={i === netWorth.length - 1 ? 0.9 : 0.45}
                  />
                  <text
                    x={x + barW / 2}
                    y={194}
                    textAnchor="middle"
                    fontSize="9"
                    fill="var(--text-muted)"
                    className="tabular-nums"
                  >
                    {pt.date.slice(5, 7)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Top Merchants Breakdown */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
          <h2 className="card-title">Top Merchants (12 Months)</h2>
          <span className="section-label">Excluding internal transfers</span>
        </div>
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
              <tr key={m.name}>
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
    </div>
  );
};
