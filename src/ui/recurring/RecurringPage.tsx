import React, { useEffect, useState } from "react";
import { api } from "../../contracts/api";
import type { Category, RecurringSeries } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { CACHE_KEYS, getCached, setCached } from "../../state/dataCache";
import { formatYearMonth, getCurrentYearMonth } from "../../utils/date";
import { Icon } from "../shared/Icon";
import { formatCents, MoneyCell } from "../shared/MoneyCell";

function formatPriceHikeBadge(r: RecurringSeries): string {
  const deltaCents = Math.abs(r.last_amount_cents) - Math.abs(r.expected_amount_cents);
  const pct = r.price_change_pct != null ? Math.round(r.price_change_pct) : null;
  if (deltaCents > 0 && pct != null) {
    return `+${formatCents(deltaCents)}/mo (+${pct}% ↑)`;
  }
  if (pct != null) {
    return `+${pct}% ↑`;
  }
  return "Price hike ↑";
}

export const RecurringPage: React.FC = () => {
  const { refreshTick, triggerRefresh, pushToast, navigateToTransactions } = useApp();
  const [series, setSeries] = useState<RecurringSeries[]>(
    () => getCached<RecurringSeries[]>(CACHE_KEYS.recurring) ?? [],
  );
  const [categories, setCategories] = useState<Category[]>(
    () => getCached<Category[]>(CACHE_KEYS.categories) ?? [],
  );
  const [detecting, setDetecting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [rec, cats] = await Promise.all([api.getRecurring(), api.getCategories()]);
        if (!cancelled) {
          setCached(CACHE_KEYS.recurring, rec);
          setCached(CACHE_KEYS.categories, cats);
          setSeries(rec);
          setCategories(cats);
        }
      } catch (err) {
        if (!cancelled) {
          pushToast(err instanceof Error ? err.message : "Failed to load recurring bills");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick, pushToast]);

  const handleRedetect = async () => {
    setDetecting(true);
    try {
      const detected = await api.detectRecurring();
      setSeries(detected);
      triggerRefresh();
      pushToast(`Detected ${detected.length} recurring ${detected.length === 1 ? "bill" : "bills"}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to re-detect recurring bills");
    } finally {
      setDetecting(false);
    }
  };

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
            Due {series[0]?.next_expected_date ?? "—"}
            {series[0] ? (
              <>
                {" · "}
                <MoneyCell cents={series[0].last_amount_cents} />
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* Upcoming Bills Calendar Strip */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Upcoming Bills Calendar ({formatYearMonth(calendarMonth, "long")})</h2>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Predicted from historical cadence · Click any bill to view past charges
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void handleRedetect()}
            disabled={detecting}
          >
            <Icon name="refresh" size={12} />
            {detecting ? "Scanning..." : "Re-detect Recurring Bills"}
          </button>
        </div>

        {series.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              <Icon name="recurring" size={16} />
            </div>
            <div className="empty-state-title">No recurring bills detected yet</div>
            <div className="empty-state-desc">
              Once 2+ months of transactions exist, click Re-detect Recurring Bills to identify subscriptions, utilities, and price hikes.
            </div>
            <div className="empty-state-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleRedetect()}
                disabled={detecting}
              >
                <Icon name="refresh" size={12} /> Scan Transaction History
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(195px, 1fr))", gap: 10 }}>
            {series.map((r) => (
              <button
                key={r.id}
                type="button"
                className="driver-card"
                onClick={() => navigateToTransactions(r.merchant_name, "all")}
                style={{
                  borderColor: r.status === "price_hike" ? "rgba(249, 138, 152, 0.42)" : undefined,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <span className="mono tabular-nums" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {r.next_expected_date}
                  </span>
                  {r.status === "price_hike" && (
                    <span className="variance-pill variance-spike" style={{ fontSize: 10 }}>
                      {formatPriceHikeBadge(r)}
                    </span>
                  )}
                </div>
                <div style={{ fontWeight: 600, marginTop: 6, color: "var(--text-primary)" }}>{r.merchant_name}</div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8 }}>
                  <span className="badge chip-shared" style={{ fontSize: 10, textTransform: "capitalize" }}>
                    {r.cadence}
                  </span>
                  <span style={{ fontWeight: 600 }}>
                    <MoneyCell cents={r.last_amount_cents} />
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Detailed Subscription Table */}
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="card-header" style={{ padding: "14px 16px 8px", marginBottom: 0 }}>
          <h2 className="card-title">Detected Recurring Series</h2>
        </div>
        {series.length === 0 ? (
          <div style={{ padding: "12px 16px 16px", fontSize: 12, color: "var(--text-muted)" }}>
            No recurring series to display.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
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
                  <tr
                    key={r.id}
                    style={{ cursor: "pointer" }}
                    onClick={() => navigateToTransactions(r.merchant_name, "all")}
                  >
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
                      {r.status === "price_hike" ? (
                        <span className="variance-pill variance-spike">
                          {formatPriceHikeBadge(r)}
                        </span>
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
        )}
      </div>
    </div>
  );
};
