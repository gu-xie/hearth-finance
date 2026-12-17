import React, { useEffect, useState } from "react";
import { api } from "../../contracts/api";
import type { Category, RecurringSeries } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { formatYearMonth, getCurrentYearMonth } from "../../utils/date";
import { MoneyCell } from "../shared/MoneyCell";
import { VariancePill } from "../shared/VariancePill";

export const RecurringPage: React.FC = () => {
  const { refreshTick } = useApp();
  const [series, setSeries] = useState<RecurringSeries[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [rec, cats] = await Promise.all([api.getRecurring(), api.getCategories()]);
      if (!cancelled) {
        setSeries(rec);
        setCategories(cats);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const catById = new Map(categories.map((c) => [c.id, c]));
  const totalMonthly = series.reduce((s, r) => s + Math.abs(r.last_amount_cents), 0);
  const priceHikes = series.filter((r) => r.status === "price_hike");
  const calendarMonth = series[0]?.next_expected_date.slice(0, 7) || getCurrentYearMonth();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="grid-3">
        <div className="card card-compact">
          <div className="section-label">Monthly Recurring Total</div>
          <div className="kpi-figure" style={{ marginTop: 6 }}>
            <MoneyCell cents={-totalMonthly} />
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            {series.length} detected subscriptions &amp; bills
          </div>
        </div>

        <div className="card card-compact">
          <div className="section-label">Price-Hike Alerts</div>
          <div className="kpi-figure" style={{ marginTop: 6, color: priceHikes.length ? "var(--red)" : "var(--green)" }}>
            {priceHikes.length}
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
            {priceHikes.map((p) => p.merchant_name).join(", ") || "None detected"}
          </div>
        </div>

        <div className="card card-compact">
          <div className="section-label">Next Upcoming Bill</div>
          <div style={{ fontSize: 15, fontWeight: 600, marginTop: 6 }}>
            {series[0]?.merchant_name ?? "—"}
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }} className="tabular-nums">
            Due {series[0]?.next_expected_date ?? "—"} ·{" "}
            {series[0] ? <MoneyCell cents={series[0].last_amount_cents} /> : ""}
          </div>
        </div>
      </div>

      {/* Upcoming Bills Calendar Strip */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Upcoming Bills Calendar ({formatYearMonth(calendarMonth, "short")})</h2>
          <span className="section-label">Predicted from transaction cadence</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(175px, 1fr))", gap: 10 }}>
          {series.map((r) => (
            <div
              key={r.id}
              style={{
                padding: 10,
                borderRadius: "var(--radius-md)",
                background: "var(--bg-canvas)",
                border:
                  r.status === "price_hike"
                    ? "1px solid var(--red-soft)"
                    : "1px solid var(--border-hairline)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="mono tabular-nums" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {r.next_expected_date}
                </span>
                {r.status === "price_hike" && r.price_change_pct != null && (
                  <VariancePill variancePct={r.price_change_pct} forceSpike />
                )}
              </div>
              <div style={{ fontWeight: 600, marginTop: 6 }}>{r.merchant_name}</div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
                <span className="badge chip-shared" style={{ fontSize: 10, textTransform: "capitalize" }}>
                  {r.cadence}
                </span>
                <MoneyCell cents={r.last_amount_cents} />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Detailed Subscription Table */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
          <h2 className="card-title">Detected Recurring Series</h2>
        </div>
        <table className="data-table">
          <thead>
            <tr>
              <th>Merchant</th>
              <th>Category</th>
              <th>Cadence</th>
              <th>Next Due</th>
              <th>Status</th>
              <th className="num">Expected</th>
              <th className="num">Last Charge</th>
            </tr>
          </thead>
          <tbody>
            {series.map((r) => (
              <tr key={r.id}>
                <td style={{ fontWeight: 500 }}>{r.merchant_name}</td>
                <td>
                  <span className="badge chip-shared">
                    {catById.get(r.category_id ?? "")?.name ?? "Bills"}
                  </span>
                </td>
                <td style={{ textTransform: "capitalize", color: "var(--text-secondary)" }}>{r.cadence}</td>
                <td className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                  {r.next_expected_date}
                </td>
                <td>
                  {r.status === "price_hike" && r.price_change_pct != null ? (
                    <VariancePill variancePct={r.price_change_pct} forceSpike />
                  ) : (
                    <span className="badge badge-local">Active</span>
                  )}
                </td>
                <td className="num" style={{ color: "var(--text-muted)" }}>
                  <MoneyCell cents={r.expected_amount_cents} />
                </td>
                <td className="num" style={{ fontWeight: 600 }}>
                  <MoneyCell cents={r.last_amount_cents} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
