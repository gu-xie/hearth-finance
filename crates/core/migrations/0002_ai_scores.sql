-- Hearth Finance AI Decision Score Breakdowns (v0002)
-- Forward-compatible migration adding nullable columns to transactions.

ALTER TABLE transactions ADD COLUMN ai_scores_json TEXT;
ALTER TABLE transactions ADD COLUMN ai_privacy_scope TEXT;
ALTER TABLE transactions ADD COLUMN ai_latency_ms INTEGER;
