import React, { useEffect, useRef, useState } from "react";
import { api } from "../../contracts/api";
import type { AiStatus, InsightsAnswer } from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "./Icon";
import { MoneyCell } from "./MoneyCell";
import { PrivacyBadge } from "./PrivacyBadge";

interface AskHearthModalProps {
  open: boolean;
  onClose: () => void;
}

const SUGGESTED_QUESTIONS = [
  "How much did we spend on dining this month?",
  "What are our largest expenses recently?",
  "How much did we save last month?",
  "Which subscriptions went up in price?",
];

export const AskHearthModal: React.FC<AskHearthModalProps> = ({ open, onClose }) => {
  const { pushToast, navigateToTransactions } = useApp();
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<InsightsAnswer | null>(null);
  const [lastPrompt, setLastPrompt] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .getAiStatus()
      .then((status) => {
        if (!cancelled) setAiStatus(status);
      })
      .catch(() => {
        // Keep modal usable even if status lookup fails
      });
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const submitQuestion = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || asking) return;
    setQuestion(trimmed);
    setLastPrompt(trimmed);
    setAsking(true);
    try {
      const res = await api.askHearth(trimmed);
      setAnswer(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to query Hearth");
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const inspectMerchant = (merchantName: string) => {
    onClose();
    navigateToTransactions(merchantName, "all");
  };

  return (
    <div
      className="overlay-backdrop ask-hearth-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Ask Hearth AI"
      onClick={onClose}
    >
      <div className="glass-panel ask-hearth-panel" onClick={(e) => e.stopPropagation()}>
        <div className="ask-hearth-head">
          <div className="ask-hearth-brand">
            <span className="ask-hearth-orb" aria-hidden="true">
              <Icon name="sparkles" size={14} />
            </span>
            <div>
              <h2 className="ask-hearth-title">Ask Hearth</h2>
              <p className="ask-hearth-sub">Grounded answers straight from your ledger</p>
            </div>
          </div>
          <div className="ask-hearth-head-actions">
            <PrivacyBadge
              scope={aiStatus?.insights_profile.privacy_scope ?? "on_this_host"}
              host={aiStatus?.insights_profile.host}
            />
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={onClose}
              aria-label="Close Ask Hearth"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="ask-hearth-form">
          <input
            ref={inputRef}
            type="text"
            className="input ask-hearth-input"
            placeholder="Ask about spending, merchants, trends, or savings…"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={asking}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={asking || !question.trim()}>
            {asking ? "Thinking…" : "Ask"}
          </button>
        </form>

        {!answer && !asking && (
          <div className="ask-hearth-suggestions">
            <span className="section-label">Try asking</span>
            <div className="ask-hearth-chips">
              {SUGGESTED_QUESTIONS.map((q, idx) => (
                <button
                  key={q}
                  type="button"
                  className="filter-chip ask-hearth-chip"
                  style={{ animationDelay: `${idx * 45}ms` }}
                  onClick={() => void submitQuestion(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {asking && (
          <div className="ask-hearth-loading" role="status" aria-live="polite">
            <span className="ask-hearth-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span>Checking your ledger for “{lastPrompt}”…</span>
          </div>
        )}

        {answer && !asking && (
          <div className="ask-hearth-answer">
            {lastPrompt && <div className="ask-hearth-prompt">{lastPrompt}</div>}
            <p className="ask-hearth-text">{answer.answer}</p>
            {answer.citations.length > 0 && (
              <div className="ask-hearth-citations">
                {answer.citations.map((cit) => (
                  <button
                    key={cit.transaction_id}
                    type="button"
                    className="badge chip-shared tabular-nums ask-hearth-citation"
                    onClick={() => inspectMerchant(cit.merchant_name)}
                    title={`Inspect ${cit.merchant_name} transactions`}
                  >
                    {cit.posted_date.slice(5)} · {cit.merchant_name} (<MoneyCell cents={cit.amount_cents} />)
                  </button>
                ))}
              </div>
            )}
            <div className="ask-hearth-meta">
              <span className="mono tabular-nums">
                {answer.provider_id} · {answer.latency_ms}ms
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setAnswer(null);
                  setLastPrompt(null);
                  setQuestion("");
                  inputRef.current?.focus();
                }}
              >
                Ask another
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
