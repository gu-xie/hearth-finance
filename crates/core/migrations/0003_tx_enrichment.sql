-- Hearth Money Transaction Provider Enrichment (v0003)
-- Preserves upstream bank/aggregator category hints and payment channels for classification.

ALTER TABLE transactions ADD COLUMN provider_category TEXT;
ALTER TABLE transactions ADD COLUMN payment_channel TEXT;
