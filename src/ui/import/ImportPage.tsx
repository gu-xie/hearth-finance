import React, { useState } from "react";
import { api } from "../../contracts/api";
import type { ImportCommitResponse, ImportPreviewResponse } from "../../contracts/types";
import { SAMPLE_MONARCH_CSV } from "../../demo/demoApi";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";
import { MoneyCell } from "../shared/MoneyCell";

export const ImportPage: React.FC = () => {
  const { triggerRefresh, pushToast } = useApp();
  const [format, setFormat] = useState<ImportPreviewResponse["format"]>("monarch_csv");
  const [rawContent, setRawContent] = useState("");
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const runPreview = async (content: string, fmt: ImportPreviewResponse["format"]) => {
    if (!content.trim()) return;
    setLoading(true);
    setCommitResult(null);
    try {
      const res = await api.previewImport(content, fmt);
      setPreview(res);
    } finally {
      setLoading(false);
    }
  };

  const handleLoadSampleMonarch = async () => {
    setFormat("monarch_csv");
    setRawContent(SAMPLE_MONARCH_CSV);
    await runPreview(SAMPLE_MONARCH_CSV, "monarch_csv");
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const ext = file.name.toLowerCase();
    const detected: ImportPreviewResponse["format"] = ext.endsWith(".ofx")
      ? "ofx"
      : ext.endsWith(".qfx")
        ? "qfx"
        : ext.endsWith(".qif")
          ? "qif"
          : "monarch_csv";
    setFormat(detected);
    setRawContent(text);
    await runPreview(text, detected);
  };

  const handleCommit = async () => {
    if (!preview) return;
    setLoading(true);
    try {
      const res = await api.commitImport(preview);
      setCommitResult(res);
      triggerRefresh();
      pushToast(
        `Imported ${res.imported_count} transactions (${res.skipped_duplicates} duplicates skipped)`,
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Monarch Money Migration Wizard Header Card */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Monarch Money Migration Wizard &amp; File Importer</h2>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              Supports Monarch <code>transactions.csv</code>, generic CSV, OFX/QFX, and QIF with fingerprint deduplication.
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleLoadSampleMonarch()}
          >
            <Icon name="import" size={13} /> Load Sample Monarch Export
          </button>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
          <div className="segmented" role="tablist" aria-label="Import format">
            {(
              [
                ["monarch_csv", "Monarch CSV"],
                ["csv", "Bank CSV"],
                ["ofx", "OFX / QFX"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={format === id}
                className={`segmented-btn ${format === id ? "active" : ""}`}
                onClick={() => setFormat(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="btn btn-sm" style={{ cursor: "pointer" }}>
            Upload File (.csv / .ofx / .qfx)
            <input
              type="file"
              accept=".csv,.ofx,.qfx,.qif"
              style={{ display: "none" }}
              onChange={(e) => void handleFileUpload(e)}
            />
          </label>
        </div>

        <textarea
          className="textarea mono"
          rows={5}
          style={{ width: "100%", fontSize: 11 }}
          placeholder="Paste Monarch Money transactions.csv or upload a file above..."
          value={rawContent}
          onChange={(e) => setRawContent(e.target.value)}
        />

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
          <button
            type="button"
            className="btn"
            disabled={!rawContent.trim() || loading}
            onClick={() => void runPreview(rawContent, format)}
          >
            Preview &amp; Check Duplicates
          </button>
        </div>
      </div>

      {/* Commit Confirmation Banner */}
      {commitResult && (
        <div className="card card-compact" style={{ borderColor: "var(--green-soft)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="badge badge-local">Import Committed</span>
            <span style={{ fontSize: 13 }}>
              Imported <strong className="tabular-nums">{commitResult.imported_count}</strong> new transactions and skipped{" "}
              <strong className="tabular-nums">{commitResult.skipped_duplicates}</strong> duplicates.
            </span>
          </div>
        </div>
      )}

      {/* Deduplication Preview Table */}
      {preview && (
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <div className="card-header" style={{ padding: "14px 16px 10px", marginBottom: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h2 className="card-title">Import Preview</h2>
              <span className="badge badge-local tabular-nums">{preview.new_rows} New</span>
              <span className="badge badge-cloud tabular-nums">{preview.duplicate_rows} Duplicates Detected</span>
              <span className="badge chip-shared tabular-nums">{preview.total_rows} Total</span>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={preview.new_rows === 0 || loading}
              onClick={() => void handleCommit()}
            >
              Commit {preview.new_rows} New Rows
            </button>
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Merchant</th>
                <th>Category</th>
                <th>Account</th>
                <th>Dedup Status</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((row) => (
                <tr key={row.row_index}>
                  <td className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                    {row.posted_date}
                  </td>
                  <td style={{ fontWeight: 500 }}>{row.merchant_name}</td>
                  <td>
                    <span className="badge chip-shared">{row.category_name}</span>
                  </td>
                  <td style={{ color: "var(--text-secondary)", fontSize: 12 }}>{row.account_name}</td>
                  <td>
                    {row.status === "duplicate" ? (
                      <span className="badge badge-cloud" title={row.reason}>
                        Duplicate (Skipped)
                      </span>
                    ) : (
                      <span className="badge badge-local">New</span>
                    )}
                  </td>
                  <td className="num">
                    <MoneyCell cents={row.amount_cents} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
