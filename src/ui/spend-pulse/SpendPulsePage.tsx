import React, { useEffect, useState } from "react";
import { api } from "../../contracts/api";
import type { BaselineWindow, SpendPulseReport } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { formatYearMonth, getCurrentYearMonth, getDaysInYearMonth } from "../../utils/date";
import { MoneyCell } from "../shared/MoneyCell";
import { SparklineBars } from "../shared/SparklineBars";
import { VariancePill } from "../shared/VariancePill";

const BASELINE_OPTIONS: Array<{ id: BaselineWindow; label: string }> = [
  { id: "last_month", label: "vs Last Month" },
  { id: "avg_3m", label: "vs 3-Mo Avg" },
  { id: "avg_6m", label: "vs 6-Mo Avg" },
  { id: "same_month_last_year", label: "vs Last Year" },
];

export const SpendPulsePage: React.FC = () => {
  const { refreshTick, pushToast } = useApp();
  const [baseline, setBaseline] = useState<BaselineWindow>("avg_6m");
  const [paceAdjusted, setPaceAdjusted] = useState(true);
  const [report, setReport] = useState<SpendPulseReport | null>(null);
  const currentMonth = getCurrentYearMonth();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.getSpendPulse({
          month: currentMonth,
          baseline,
          pace_adjusted: paceAdjusted,
        });
        if (!cancelled) setReport(res);
      } catch (err) {
        if (!cancelled) {
          pushToast(err instanceof Error ? err.message : "Failed to load Spend Pulse");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [baseline, paceAdjusted, refreshTick, currentMonth, pushToast]);

  const baselineLabel = BASELINE_OPTIONS.find((o) => o.id === baseline)?.label ?? "vs 6-Mo Avg";
  const displayMonth = report?.month ?? currentMonth;
  const asOfDay = report?.as_of_day ?? new Date().getDate();
  const daysInMonth = report?.days_in_month ?? getDaysInYearMonth(displayMonth);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Controls Bar */}
      <div
        className="card card-compact"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}
      >
        <div className="segmented" role="tablist" aria-label="Spend Pulse baseline">
          {BASELINE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={baseline === opt.id}
              className={`segmented-btn ${baseline === opt.id ? "active" : ""}`}
              onClick={() => setBaseline(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 12 }}>
          <input
            type="checkbox"
            checked={paceAdjusted}
            onChange={(e) => setPaceAdjusted(e.target.checked)}
          />
          <span>
            <strong>Pace Adjusted</strong>{" "}
            <span style={{ color: "var(--text-muted)" }}>
              (Day {asOfDay} of {daysInMonth})
            </span>
          </span>
        </label>
      </div>

      {/* KPI Cards */}
      <div className="grid-4">
        <div className="card card-compact">
          <div className="section-label">MTD Spend ({formatYearMonth(displayMonth, "short")})</div>
          <div className="kpi-figure" style={{ marginTop: 6 }}>
            <MoneyCell cents={report?.total_current_cents ?? 0} />
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            Actual categorized outflows
          </div>
        </div>

        <div className="card card-compact">
          <div className="section-label">Baseline ({baselineLabel})</div>
          <div className="kpi-figure" style={{ marginTop: 6 }}>
            <MoneyCell cents={report?.total_baseline_cents ?? 0} />
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            {paceAdjusted ? `Matched through day ${asOfDay}` : "Full-month rolling baseline"}
          </div>
        </div>

        <div className="card card-compact">
          <div className="section-label">Net Variance</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
            <span className="kpi-figure">
              <MoneyCell cents={report?.total_delta_cents ?? 0} showSign />
            </span>
            {report && <VariancePill variancePct={report.total_variance_pct} />}
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            Observation over guilt
          </div>
        </div>

        <div className="card card-compact">
          <div className="section-label">Projected Month-End</div>
          <div className="kpi-figure" style={{ marginTop: 6 }}>
            <MoneyCell cents={report?.total_projected_cents ?? 0} />
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            Fixed bills held constant
          </div>
        </div>
      </div>

      {/* Main Consumption Table + Variance Drivers Sidebar */}
      <div className="grid-main-aside">
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
            <h2 className="card-title">Category Consumption &amp; Variance</h2>
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              {baselineLabel} · {paceAdjusted ? "Pace Adjusted" : "Full Month"}
            </span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>6-Mo Trend</th>
                  <th className="num">MTD</th>
                  <th className="num">Baseline</th>
                  <th className="num">Delta</th>
                  <th className="num">Variance</th>
                  <th className="num">Projected</th>
                </tr>
              </thead>
              <tbody>
                {(report?.rows ?? []).map((row) => (
                  <tr key={row.category_id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{row.category_name}</div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        {row.group_name} · {row.transaction_count} tx
                      </div>
                    </td>
                    <td>
                      <SparklineBars values={row.sparkline_6m_cents} />
                    </td>
                    <td className="num">
                      <MoneyCell cents={row.current_cents} />
                    </td>
                    <td className="num" style={{ color: "var(--text-muted)" }}>
                      <MoneyCell cents={row.baseline_cents} />
                    </td>
                    <td className="num">
                      <MoneyCell cents={row.delta_cents} showSign />
                    </td>
                    <td className="num">
                      <VariancePill variancePct={row.variance_pct} />
                    </td>
                    <td className="num" style={{ color: "var(--text-secondary)" }}>
                      <MoneyCell cents={row.projected_month_end_cents} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Variance Drivers Sidebar */}
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">Variance Drivers</h2>
            <span className="section-label">Merchants</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {(report?.drivers ?? []).map((drv) => (
              <div
                key={drv.merchant_name}
                style={{
                  padding: "10px 12px",
                  borderRadius: "var(--radius-md)",
                  background: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 600, fontSize: 12 }}>{drv.merchant_name}</span>
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: drv.delta_cents > 0 ? "var(--amber)" : "var(--green)",
                    }}
                  >
                    <MoneyCell cents={drv.delta_cents} showSign />
                  </span>
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>{drv.summary}</div>
                <div style={{ marginTop: 6, display: "flex", justifyContent: "space-between", fontSize: 11 }}>
                  <span className="badge chip-shared" style={{ fontSize: 10 }}>
                    {drv.category_name}
                  </span>
                  <span className="tabular-nums" style={{ color: "var(--text-faint)" }}>
                    {drv.current_visits} visits vs {drv.baseline_avg_visits.toFixed(1)} avg
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
